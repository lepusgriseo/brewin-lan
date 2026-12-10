import { App, Modal, Notice } from "obsidian";
import { findIssues, shownIssues } from "./health";
import { LanStore } from "./lanStore";
import { Site } from "./network";
import { OVERVIEW_BOX, overviewLayout, siteNameProblem, SiteNet } from "./sites";
import { ViewContext } from "./viewContext";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Short enough for a box: the theme's font may be monospace, so count characters, not pixels. */
function fit(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(parent: Element, tag: K, attrs: Record<string, string | number>, cls?: string): SVGElementTagNameMap[K] {
  const el = activeDocument.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (cls) el.setAttribute("class", cls);
  parent.appendChild(el);
  return el;
}

/**
 * Every network at once: a box each (devices, subnets, issues), a line for each pair joined by a
 * link, and the links listed underneath with both ends. Tap a box for that network, a link for the
 * device that makes it.
 */
export function renderOverview(root: HTMLElement, ctx: ViewContext, openSite: (siteId: string) => void, openDevice: (siteId: string, path: string) => void): void {
  const wrap = root.createDiv({ cls: "brewin-lan-overview" });
  // Errors and warnings per network (gaps aren't worth a badge here), its own checks and the cross-network ones.
  const counts = new Map(
    ctx.sites.map((s) => {
      const issues = s.site.id === ctx.net.site.id
        ? ctx.issues
        : shownIssues([...findIssues(s.net, { types: ctx.settings.deviceTypes, includeRetired: ctx.settings.includeRetired }), ...ctx.store.crossIssuesFor(s.site.id)], ctx.settings);
      return [s.site.id, issues.filter((i) => i.severity !== "info").length];
    })
  );
  const countFor = (siteId: string): number => counts.get(siteId) ?? 0;
  const layout = overviewLayout(ctx.sites, ctx.links, countFor);
  const { w, h } = OVERVIEW_BOX;
  const pad = 16;

  // A phone-width pane can't show the map at a readable size: a card per network instead.
  if (root.clientWidth > 0 && root.clientWidth < 560) {
    const cards = wrap.createDiv({ cls: "brewin-lan-overview-cards" });
    for (const n of layout.nodes) {
      const card = cards.createDiv({ cls: "brewin-lan-overview-card" + (n.site.id === ctx.net.site.id ? " is-here" : ""), attr: { role: "button", tabindex: "0" } });
      card.setAttr("aria-label", `Open ${n.site.name}: ${n.devices} devices`);
      card.createDiv({ cls: "brewin-lan-overview-cardname", text: n.site.name });
      card.createDiv({ cls: "brewin-lan-muted", text: `${n.devices} device${n.devices === 1 ? "" : "s"}${n.issues ? ` · ⚠ ${n.issues}` : ""}${n.site.main ? " · main" : ""}` });
      if (n.segments.length) card.createDiv({ cls: "brewin-lan-muted brewin-lan-overview-mono", text: n.segments.join(", ") });
      const partners = layout.edges.filter((e) => e.a === n.site.id || e.b === n.site.id).map((e) => nameOf(e.a === n.site.id ? e.b : e.a));
      if (partners.length) card.createDiv({ cls: "brewin-lan-overview-partners", text: `↔ ${partners.join(", ")}` });
      const go = (): void => openSite(n.site.id);
      card.addEventListener("click", go);
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          go();
        }
      });
    }
  } else drawMap();

  function nameOf(siteId: string): string {
    return layout.nodes.find((x) => x.site.id === siteId)?.site.name ?? siteId;
  }

  function drawMap(): void {

    const svg = svgEl(wrap.createDiv({ cls: "brewin-lan-overview-map" }), "svg", {
      viewBox: `${-pad} ${-pad} ${layout.width + pad * 2} ${layout.height + pad * 2}`,
      role: "group",
      "aria-label": `${layout.nodes.length} networks, ${ctx.links.length} link${ctx.links.length === 1 ? "" : "s"} between them`,
    });
    svg.setAttribute("class", "brewin-lan-overview-svg");
    // Wide enough to read on a phone, never wider than it's drawn.
    svg.setCssStyles({ maxWidth: `${layout.width + pad * 2}px` });

    const at = new Map(layout.nodes.map((n) => [n.site.id, n]));
    for (const e of layout.edges) {
      const a = at.get(e.a);
      const b = at.get(e.b);
      if (!a || !b) continue;
      svgEl(svg, "line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, "brewin-lan-overview-link");
      // The count on the line; who links to whom is in the list underneath and the tooltip.
      const label = `${e.labels.length} link${e.labels.length === 1 ? "" : "s"}`;
      const t = svgEl(svg, "text", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 8, "text-anchor": "middle" }, "brewin-lan-overview-linklabel");
      t.textContent = label;
      svgEl(t, "title", {}).textContent = e.labels.join("\n");
    }

    for (const n of layout.nodes) {
      const here = n.site.id === ctx.net.site.id;
      const g = svgEl(svg, "g", { transform: `translate(${n.x - w / 2} ${n.y - h / 2})`, tabindex: 0, role: "button" }, "brewin-lan-overview-box" + (here ? " is-here" : ""));
      g.setAttribute("aria-label", `Open ${n.site.name}: ${n.devices} devices`);
      svgEl(g, "rect", { width: w, height: h, rx: 8 });
      const meta = `${n.devices} device${n.devices === 1 ? "" : "s"}${n.issues ? ` · ⚠ ${n.issues}` : ""}${n.site.main ? " · main" : ""}`;
      // As many subnets as fit, then a count of the rest.
      let subnets = n.segments.length ? "" : "no subnets yet";
      for (let k = 0; k < n.segments.length; k++) {
        const more = n.segments.length - k - 1;
        const next = (subnets ? `${subnets}, ` : "") + n.segments[k];
        if (next.length + (more ? ` +${more}`.length : 0) > 26) {
          subnets = `${subnets || fit(n.segments[k], 22)} +${n.segments.length - (subnets ? k : k + 1)}`;
          break;
        }
        subnets = next;
      }
      svgEl(g, "title", {}).textContent = [n.site.name, meta, ...n.segments].join("\n");
      svgEl(g, "text", { x: 12, y: 26 }, "brewin-lan-overview-name").textContent = fit(n.site.name, 19);
      svgEl(g, "text", { x: 12, y: 50 }, "brewin-lan-overview-meta").textContent = fit(meta, 25);
      svgEl(g, "text", { x: 12, y: 72 }, "brewin-lan-overview-meta brewin-lan-overview-mono").textContent = subnets;
      const go = (): void => openSite(n.site.id);
      g.addEventListener("click", go);
      g.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          go();
        }
      });
    }

  }

  const list = wrap.createDiv({ cls: "brewin-lan-overview-links" });
  list.createDiv({ cls: "brewin-lan-overview-head", text: ctx.links.length ? `Links between networks (${ctx.links.length})` : "No links between networks yet" });
  if (!ctx.links.length) {
    list.createDiv({
      cls: "brewin-lan-muted brewin-lan-overview-hint",
      text: "To link two networks, set a device's uplink to a device in the other one — pick it under Other networks in the device window, or write the link with its folder, e.g. [[Lab/Devices/Router]].",
    });
  }
  for (const l of ctx.links) {
    const row = list.createDiv({ cls: "brewin-lan-overview-row", attr: { role: "button", tabindex: "0" } });
    row.setAttr("aria-label", `Show ${l.from.device.title} in ${l.from.siteName}`);
    // "Lab · Router (port 1) → port 2 on Home · Gateway", ports only where they're known.
    const d = l.from.device;
    row.createSpan({ cls: "brewin-lan-muted", text: `${l.from.siteName} · ` });
    row.createSpan({ text: l.from.device.title });
    row.appendText(`${d.localPort !== null ? ` (port ${d.localPort})` : ""} → ${d.uplinkPort !== null ? `port ${d.uplinkPort} on ` : ""}`);
    row.createSpan({ cls: "brewin-lan-muted", text: `${l.to.siteName} · ` });
    row.createSpan({ text: l.to.device.title });
    const go = (): void => openDevice(l.from.siteId, l.from.device.path);
    row.addEventListener("click", go);
    row.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        go();
      }
    });
  }
}

/** A name, and the folders follow: `<networks folder>/<name>/Devices`, `…/Segments` and a hub note. */
export class NewSiteModal extends Modal {
  constructor(app: App, private store: LanStore, private sites: SiteNet[], private onDone: (site: Site) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal");
    contentEl.createEl("h3", { text: "New network" });
    const root = this.store.root();
    contentEl.createDiv({
      cls: "brewin-lan-muted brewin-lan-site-hint",
      text: root
        ? `A folder in ${root} with its own devices and segments, checked on its own. A device here can uplink to one in another network.`
        : "Networks are folders beside the devices folder, so the devices folder needs a parent folder first (Settings → General).",
    });
    const name = contentEl.createEl("input", { type: "text", cls: "brewin-lan-modal-title", attr: { placeholder: "Name (e.g. Lab, Office, Parents)", "aria-label": "Network name" } });
    const problem = contentEl.createDiv({ cls: "brewin-lan-site-problem" });
    const buttons = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
    const create = buttons.createEl("button", { cls: "mod-cta", text: "Create" });
    const check = (): string | null => {
      const p = root ? siteNameProblem(name.value, this.sites.map((s) => s.site)) : "There's no folder to put it in.";
      problem.setText(name.value.trim() ? p ?? "" : "");
      create.disabled = p !== null;
      return p;
    };
    const submit = async (): Promise<void> => {
      if (check() !== null) return;
      const site = await this.store.createSite(name.value.trim());
      new Notice(`Network created: ${site.name}`);
      this.close();
      this.onDone(site);
    };
    name.addEventListener("input", check);
    name.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") void submit();
    });
    create.addEventListener("click", () => void submit());
    check();
    window.setTimeout(() => name.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
