import { Notice, setIcon } from "obsidian";
import { segmentLabel } from "./network";
import { nextVerdict, ruleMatrix, rulesTable, rulesText, ruleTargets, Verdict, withVerdict } from "./rules";
import { ViewContext } from "./viewContext";

const MARK: Record<Verdict, { icon: string; word: string }> = {
  allow: { icon: "check", word: "allowed" },
  deny: { icon: "x", word: "blocked" },
  unset: { icon: "", word: "not decided" },
  same: { icon: "minus", word: "the same segment" },
};

const mark = (el: HTMLElement, v: Verdict): void => {
  if (MARK[v].icon) setIcon(el, MARK[v].icon);
};

/** A column's short name: its VLAN id, or the first word of its title. */
const short = (label: string, vlan: number | null) => (vlan !== null ? `V${vlan}` : label.split(/[\s·—-]+/)[0]);

/**
 * What may talk to what: a row per segment (where traffic starts), a column per segment and the
 * internet (where it goes). Tap a cell to go undecided → allowed → blocked. It's written to the
 * row's segment note as `allow:` / `deny:`; nothing here changes a router.
 */
export function renderRules(root: HTMLElement, ctx: ViewContext): void {
  const net = ctx.net;
  if (!net.segments.length) {
    root.createDiv({ cls: "brewin-lan-empty", text: "No segments yet. Rules are between segments: add a VLAN or subnet first (＋)." });
    return;
  }
  root.createDiv({
    cls: "brewin-lan-section-blurb",
    text: "Each row is where traffic starts, each column where it goes. Tap to change one. This documents your firewall; it doesn't set it.",
  });

  const targets = ruleTargets(net);
  const wrap = root.createDiv({ cls: "brewin-lan-rules-wrap" });
  const table = wrap.createEl("table", { cls: "brewin-lan-rules" });
  const head = table.createEl("tr");
  head.createEl("th", { cls: "brewin-lan-rules-corner", text: "From, to" });
  for (const t of targets) {
    const th = head.createEl("th", { text: t.segment ? short(t.segment.title, t.segment.vlanId) : "Internet", attr: { title: t.label, scope: "col" } });
    th.setAttr("aria-label", t.label);
    if (t.segment) th.createDiv({ cls: "brewin-lan-rules-swatch" }).style.background = ctx.colourOf(t.segment);
  }
  for (const row of ruleMatrix(net)) {
    const from = row[0].from;
    const tr = table.createEl("tr");
    const th = tr.createEl("th", { attr: { scope: "row" } });
    th.createSpan({ cls: "brewin-lan-rules-swatch is-inline" }).style.background = ctx.colourOf(from);
    th.createSpan({ text: segmentLabel(from) });
    for (const cell of row) {
      const td = tr.createEl("td");
      const m = MARK[cell.verdict];
      if (cell.verdict === "same" || !from.path) {
        mark(td.createSpan({ cls: `brewin-lan-rule is-${cell.verdict}`, attr: { "aria-label": `${segmentLabel(from)} to ${cell.to.label}: ${m.word}` } }), cell.verdict);
        continue;
      }
      const next = nextVerdict(cell.verdict);
      const b = td.createEl("button", {
        cls: `brewin-lan-rule is-${cell.verdict}`,
        attr: { "aria-label": `${segmentLabel(from)} to ${cell.to.label}: ${m.word}. Tap for ${MARK[next].word}.`, title: `${segmentLabel(from)} → ${cell.to.label}: ${m.word}` },
      });
      mark(b, cell.verdict);
      b.addEventListener("click", () => {
        void ctx.store.setRules(from, withVerdict(from, cell.to, next)).then(() => {
          ctx.store.invalidate();
          ctx.refresh();
        });
      });
    }
  }

  const legend = root.createDiv({ cls: "brewin-lan-rules-legend" });
  for (const v of ["allow", "deny", "unset", "same"] as Verdict[]) {
    const item = legend.createSpan({ cls: "brewin-lan-rules-legend-item" });
    mark(item.createSpan({ cls: `brewin-lan-rule is-${v}` }), v);
    item.createSpan({ text: MARK[v].word });
  }

  const words = rulesText(net);
  const box = root.createDiv({ cls: "brewin-lan-rules-words" });
  box.createDiv({ cls: "brewin-lan-section-title", text: "In words" });
  box.createEl("pre", { cls: "brewin-lan-rules-pre", text: words || "Nothing decided yet." });
  const actions = box.createDiv({ cls: "brewin-lan-row" });
  const copy = (label: string, text: string) => {
    const b = actions.createEl("button", { cls: "brewin-lan-chip", text: label });
    b.addEventListener("click", () => {
      void navigator.clipboard.writeText(text).then(
        () => new Notice("Copied."),
        () => new Notice("Couldn't reach the clipboard.")
      );
    });
  };
  copy("Copy the rules", words);
  copy("Copy as a table", rulesTable(net));
}
