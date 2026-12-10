import { applyFix } from "./applyFix";
import { asBuilt, isNewInPlan, LAYERS, layerOf, planDiff, plannedCount, verdict } from "./design";
import { fhrpGroups } from "./fhrp";
import { countBySeverity, findIssues, shownIssues } from "./health";
import { formatCidr, intToIp } from "./ip";
import { Network, segmentKey, segmentLabel } from "./network";
import { analyse, targetAddress, trace } from "./routing";
import { gatewayRouters } from "./routingHealth";
import { INTERNET, ruleTargets, verdictOf } from "./rules";
import { ViewContext } from "./viewContext";
import { Issue } from "./types";

const HEADINGS: Record<Issue["severity"], { title: string; blurb: string }> = {
  error: { title: "Contradictions", blurb: "Two things that cannot both be true. On a healthy network this list is empty." },
  warn: { title: "Disagreements", blurb: "The documentation argues with itself, or with the addressing plan." },
  info: { title: "Gaps", blurb: "Not faults — things not written down yet, and what that costs you." },
};

/** Kept by the view, so a vault change doesn't reset how the list is read. */
export interface HealthState {
  by: "severity" | "layer";
  /** Include planned devices (the design), or leave them out (as built). */
  withPlan: boolean;
  traceFrom: string | null;
  traceTo: string | null;
}

export const DEFAULT_HEALTH: HealthState = { by: "severity", withPlan: true, traceFrom: null, traceTo: null };

/** Everything wrong with the network as documented, worst first — or, for a plan, by layer. */
export function renderHealth(root: HTMLElement, ctx: ViewContext, state: HealthState, redraw: () => void): void {
  const planned = plannedCount(ctx.net);
  const built = planned ? asBuilt(ctx.net) : ctx.net;
  const builtIssues = planned ? shownIssues(findIssues(built, { types: ctx.settings.deviceTypes, includeRetired: ctx.settings.includeRetired }), ctx.settings) : ctx.issues;
  const withPlan = planned > 0 && state.withPlan;
  const issues = withPlan || !planned ? ctx.issues : builtIssues;
  const diff = planned ? planDiff(ctx.issues, builtIssues) : { added: [], cleared: [] };
  const net = withPlan || !planned ? ctx.net : built;

  const counts = countBySeverity(issues);
  const summary = root.createDiv({ cls: "brewin-lan-healthsummary" });
  const tile = (severity: Issue["severity"], n: number): void => {
    const box = summary.createDiv({ cls: `brewin-lan-healthtile is-${severity}` + (n === 0 ? " is-clear" : "") });
    box.createDiv({ cls: "brewin-lan-fact-value", text: String(n) });
    box.createDiv({ cls: "brewin-lan-fact-label", text: HEADINGS[severity].title.toLowerCase() });
  };
  tile("error", counts.error);
  tile("warn", counts.warn);
  tile("info", counts.info);

  const v = verdict(issues);
  const line = root.createDiv({ cls: "brewin-lan-verdict" + (v.ok ? " is-ok" : " is-bad") });
  line.createSpan({ cls: "brewin-lan-verdict-mark", text: v.ok ? "✓" : "✗" });
  line.createSpan({ text: v.text });
  if (planned) {
    const added = diff.added.filter((i) => i.severity !== "info").length;
    const cleared = diff.cleared.filter((i) => i.severity !== "info").length;
    root.createDiv({
      cls: "brewin-lan-section-blurb",
      text: `${planned} planned device${planned === 1 ? "" : "s"}: ${added || cleared ? `the plan adds ${added} problem${added === 1 ? "" : "s"} and clears ${cleared}` : "the plan neither adds nor clears a problem"}, compared with the network as built.`,
    });
  }

  // How to read the list.
  const controls = root.createDiv({ cls: "brewin-lan-health-controls" });
  const toggle = (group: HTMLElement, label: string, on: boolean, click: () => void) => {
    const b = group.createEl("button", { cls: "brewin-lan-chip" + (on ? " is-on" : ""), text: label });
    b.setAttr("aria-pressed", String(on));
    b.addEventListener("click", click);
  };
  const by = controls.createDiv({ cls: "brewin-lan-segmented", attr: { role: "group", "aria-label": "Group by" } });
  toggle(by, "By severity", state.by === "severity", () => {
    state.by = "severity";
    redraw();
  });
  toggle(by, "By layer", state.by === "layer", () => {
    state.by = "layer";
    redraw();
  });
  if (planned) {
    const plan = controls.createDiv({ cls: "brewin-lan-segmented", attr: { role: "group", "aria-label": "Planned devices" } });
    toggle(plan, "With the plan", state.withPlan, () => {
      state.withPlan = true;
      redraw();
    });
    toggle(plan, "As built", !state.withPlan, () => {
      state.withPlan = false;
      redraw();
    });
  }

  renderTrace(root, ctx, net, state, redraw);

  if (issues.length === 0) {
    root.createDiv({ cls: "brewin-lan-empty", text: "Nothing to report — every address, VLAN, port and route agrees with every other." });
    return;
  }

  const sections: { key: string; title: string; blurb: string; dot: string; items: Issue[] }[] =
    state.by === "layer"
      ? LAYERS.map((l) => ({ key: l.id, title: l.title, blurb: l.blurb, dot: "", items: issues.filter((i) => layerOf(i.code) === l.id) }))
      : (["error", "warn", "info"] as const).map((s) => ({ key: s, title: HEADINGS[s].title, blurb: HEADINGS[s].blurb, dot: s, items: issues.filter((i) => i.severity === s) }));

  for (const sec of sections) {
    if (sec.items.length === 0) continue;
    const section = root.createDiv({ cls: "brewin-lan-healthgroup" });
    const head = section.createDiv({ cls: "brewin-lan-section-head" });
    if (sec.dot) head.createSpan({ cls: `brewin-lan-dot is-${sec.dot}` });
    head.createSpan({ cls: "brewin-lan-section-title", text: sec.title });
    head.createSpan({ cls: "brewin-lan-count", text: String(sec.items.length) });
    section.createDiv({ cls: "brewin-lan-section-blurb", text: sec.blurb });
    const order = { error: 0, warn: 1, info: 2 };
    for (const issue of [...sec.items].sort((a, b) => order[a.severity] - order[b.severity])) {
      renderRow(section, ctx, issue, state.by === "layer", withPlan && isNewInPlan(issue, diff.added));
    }
  }
}

function renderRow(section: HTMLElement, ctx: ViewContext, issue: Issue, showSeverity: boolean, newInPlan: boolean): void {
  const row = section.createDiv({ cls: "brewin-lan-issue-row" });
  // The code is for searching and for the README, not for reading: kept as the tooltip.
  row.setAttr("title", issue.code);
  const text = row.createDiv({ cls: "brewin-lan-issue-text" });
  if (showSeverity) {
    text.createSpan({ cls: `brewin-lan-dot is-${issue.severity}` });
    text.createSpan({ cls: "brewin-lan-sr-only", text: `${HEADINGS[issue.severity].title.replace(/s$/, "")}: ` });
  }
  if (newInPlan) text.createSpan({ cls: "brewin-lan-pill is-plan", text: "plan" });
  text.createSpan({ text: issue.message });
  const actions = row.createDiv({ cls: "brewin-lan-issue-actions" });
  // One obvious change settles it: offered first, as the change itself rather than "Fix".
  if (issue.fix) {
    const fix = issue.fix;
    const b = actions.createEl("button", { cls: "brewin-lan-chip is-cta brewin-lan-fix", text: fix.label });
    b.addEventListener("click", () => {
      b.disabled = true;
      void applyFix(ctx, fix);
    });
  }
  // Most gaps are a field to fill in on a device, so the editor is one tap away — not the note,
  // where the field has to be found and typed in YAML.
  const device = issue.path ? ctx.net.byPath.get(issue.path) : undefined;
  if (device) {
    const edit = actions.createEl("button", { cls: "brewin-lan-chip" + (issue.fix ? "" : " is-cta"), text: "Edit" });
    edit.addEventListener("click", () => ctx.edit(device));
    const show = actions.createEl("button", { cls: "brewin-lan-chip", text: "Show" });
    show.setAttr("aria-label", `Show ${device.title} on the diagram`);
    show.addEventListener("click", () => ctx.focus(device.path));
  }
  if (issue.path) {
    const open = actions.createEl("button", { cls: "brewin-lan-chip", text: device ? "Note" : "Open" });
    open.addEventListener("click", () => ctx.open(issue.path as string));
  }
  if (issue.otherPath && issue.otherPath !== issue.path) {
    const other = actions.createEl("button", { cls: "brewin-lan-chip", text: "Other" });
    other.addEventListener("click", () => ctx.open(issue.otherPath as string));
  }
}

/** Pick a VLAN and a destination, and follow the routing tables hop by hop. */
function renderTrace(root: HTMLElement, ctx: ViewContext, net: Network, state: HealthState, redraw: () => void): void {
  const segs = net.segments.filter((s) => s.cidr);
  if (segs.length === 0) return;
  const card = root.createEl("details", { cls: "brewin-lan-trace" });
  card.open = state.traceFrom !== null;
  card.createEl("summary", { text: "Trace traffic between VLANs" });
  // Open stays open across redraws: the choice of VLANs is what remembers it.
  card.addEventListener("toggle", () => {
    state.traceFrom = card.open ? segmentKey(from) : null;
    if (!card.open) state.traceTo = null;
  });
  const pick = card.createDiv({ cls: "brewin-lan-row is-wrap" });
  const targets = ruleTargets(net).filter((t) => t.segment === null || t.segment.cidr);
  const from = segs.find((s) => segmentKey(s) === state.traceFrom) ?? segs[0];
  const to = targets.find((t) => t.key === state.traceTo) ?? targets.find((t) => t.key !== segmentKey(from)) ?? targets[0];
  const dropdown = (label: string, options: { key: string; label: string }[], value: string, set: (v: string) => void) => {
    const wrap = pick.createEl("label", { cls: "brewin-lan-field is-wide" });
    wrap.createSpan({ cls: "brewin-lan-field-label", text: label });
    const s = wrap.createEl("select", { cls: "dropdown brewin-lan-select" });
    for (const o of options) s.createEl("option", { value: o.key, text: o.label });
    s.value = value;
    s.addEventListener("change", () => {
      set(s.value);
      redraw();
    });
  };
  dropdown("From", segs.map((s) => ({ key: segmentKey(s), label: segmentLabel(s) })), segmentKey(from), (v) => {
    state.traceFrom = v;
    state.traceTo ??= to.key;
  });
  dropdown("To", targets.map((t) => ({ key: t.key, label: t.label })), to.key, (v) => {
    state.traceTo = v;
    state.traceFrom ??= segmentKey(from);
  });

  const out = card.createDiv({ cls: "brewin-lan-trace-result" });
  const rule = verdictOf(from, to);
  out.createDiv({ cls: "brewin-lan-muted", text: rule === "allow" ? "The rules allow this." : rule === "deny" ? "The rules block this; the trace shows where it would go if they didn't." : rule === "same" ? "The same VLAN: no router in the way." : "The rules haven't decided this one yet." });
  if (rule === "same") return;
  const a = analyse(net);
  const groups = fhrpGroups(net);
  const start = gatewayRouters(a, groups, from)[0];
  if (!start) {
    out.createDiv({ text: `${segmentLabel(from)} has ${from.gateway ? `no device holding its gateway ${from.gateway}` : "no gateway recorded"}, so there's no first router to start from.` });
    return;
  }
  const dest = targetAddress(to.segment);
  if (dest === null) return;
  const there = trace(a, start, dest);
  const list = out.createEl("ol", { cls: "brewin-lan-hops" });
  list.createEl("li", { text: `${segmentLabel(from)} → gateway ${from.gateway} on ${start.title}` });
  for (const h of there.hops) list.createEl("li", { text: h.text });
  const good = there.end === "delivered" || (there.end === "leaves" && to.key === INTERNET);
  const bad = there.end === "no-route" || there.end === "loop" || (there.end === "leaves" && to.key !== INTERNET);
  out.createDiv({ cls: "brewin-lan-verdict" + (good ? " is-ok" : bad ? " is-bad" : ""), text: `${good ? "✓ " : bad ? "✗ " : ""}${bad && there.end === "leaves" ? `${there.why.charAt(0).toUpperCase()}${there.why.slice(1)}.` : there.text}` });

  // And back, for a VLAN here.
  if (!to.segment || !good) return;
  const back = gatewayRouters(a, groups, to.segment)[0];
  const home = targetAddress(from);
  if (!back || home === null) return;
  const r = trace(a, back, home);
  const ok = r.end === "delivered";
  const unknown = r.end === "unknown";
  out.createDiv({ cls: "brewin-lan-k", text: `Replies, from ${back.title} to ${intToIp(home)} (${from.cidr ? formatCidr(from.cidr) : ""})` });
  const backList = out.createEl("ol", { cls: "brewin-lan-hops" });
  for (const h of r.hops) backList.createEl("li", { text: h.text });
  out.createDiv({ cls: "brewin-lan-verdict" + (ok ? " is-ok" : unknown ? "" : " is-bad"), text: `${ok ? "✓ " : unknown ? "" : "✗ "}${r.end === "leaves" ? `${r.why.charAt(0).toUpperCase()}${r.why.slice(1)}.` : r.text}` });
}
