import { stepLabel } from "./undo";
import { addBtn, iconBtn, moreBtn, MoreItem, showMenuAt, viewBar } from "./bar";
import { SearchModal } from "./searchModal";
import { buildTopology } from "./topology";
import { saveDiagram } from "./topoExport";
import { ItemView, Menu, Notice, setIcon, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { findIssues, countBySeverity, shownIssues } from "./health";
import { DeviceModal } from "./deviceModal";
import { SegmentModal } from "./segmentModal";
import { ImportModal } from "./importModal";
import { drawnNetwork, renderTopology, TopoState } from "./topologyTab";
import { renderDevices, DeviceFilters, DEFAULT_FILTERS } from "./devicesTab";
import { renderAddresses, AddressState } from "./addressesTab";
import { DEFAULT_HEALTH, HealthState, renderHealth } from "./healthTab";
import { renderRules } from "./rulesTab";
import { renderPower } from "./powerTab";
import { renderExport, ExportState } from "./exportTab";
import { renderReport, ReportState } from "./reportTab";
import { renderCalculator, CalcState, EMPTY_CALC } from "./calculatorTab";
import { NewSiteModal, renderOverview } from "./sitesTab";
import { colourFor, ViewContext } from "./viewContext";
import type BrewinLanPlugin from "./main";
import { Device, Issue, Segment } from "./types";
import { Network, segmentKey } from "./network";

export const LAN_VIEW_TYPE = "brewin-lan";

export type Tab = "topology" | "devices" | "addresses" | "rules" | "power" | "health" | "export" | "report" | "calculator" | "overview";

/** The four looked at most are always in the strip; the rest sit under ⋯ and join it when there is room. */
const TABS: { id: Tab; label: string; icon: string; more?: boolean }[] = [
  { id: "topology", label: "Map", icon: "git-fork" },
  { id: "devices", label: "Devices", icon: "list" },
  { id: "addresses", label: "Addresses", icon: "layout-grid" },
  { id: "health", label: "Health", icon: "stethoscope" },
  { id: "rules", label: "Rules", icon: "shield", more: true },
  { id: "power", label: "Power", icon: "zap", more: true },
  { id: "export", label: "Export", icon: "file-down", more: true },
  { id: "report", label: "Report", icon: "file-text", more: true },
  { id: "calculator", label: "Calculator", icon: "calculator", more: true },
];

export class LanView extends ItemView {
  private tab: Tab = "topology";
  /** The network this tab looks at, by folder; null is the main one. Saved with the tab, so two
   *  tabs can show two networks and each comes back as it was. */
  private siteId: string | null = null;
  /** Kept across renders, so a vault change doesn't move the diagram or lose a filter. */
  private topo: TopoState;
  private filters: DeviceFilters = { ...DEFAULT_FILTERS };
  private addresses: AddressState = { segment: null };
  private health: HealthState = { ...DEFAULT_HEALTH };
  private exportState: ExportState;
  private reportState: ReportState = { note: "" };
  private calc: CalcState = { ...EMPTY_CALC };
  /** The health check for the network last read — rerun only when the network is. */
  private checked: { net: Network; issues: Issue[] } | null = null;
  /** Each tab keeps its scroll position across redraws. */
  private scrollByTab = new Map<Tab, number>();

  constructor(leaf: WorkspaceLeaf, private plugin: BrewinLanPlugin) {
    super(leaf);
    this.topo = { mode: plugin.settings.layoutMode, pan: { x: 0, y: 0 }, zoom: 1, selected: null, highlight: null, fitted: false, around: null };
    this.exportState = { format: plugin.settings.lastExport, includePlanned: false };
  }

  getViewType(): string {
    return LAN_VIEW_TYPE;
  }
  getDisplayText(): string {
    const sites = this.plugin.store.sites();
    if (sites.length < 2) return "LAN";
    if (this.tab === "overview") return "LAN · all networks";
    return `LAN · ${this.plugin.store.network(this.siteId).site.name}`;
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), site: this.siteId, tab: this.tab };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const s = (state ?? {}) as { site?: unknown; tab?: unknown };
    if (typeof s.site === "string") this.siteId = s.site;
    if (s.tab === "overview") this.tab = "overview";
    await super.setState(state, result);
    if (this.contentEl.isConnected) this.render();
  }

  /** The network this tab shows. */
  currentNet(): Network {
    return this.plugin.store.network(this.siteId);
  }

  /** Look at another network: its diagram, with the device selected when one is named. */
  openSite(siteId: string, devicePath: string | null = null): void {
    if (siteId !== (this.siteId ?? this.plugin.store.sites()[0].site.id)) {
      this.topo = { ...this.topo, pan: { x: 0, y: 0 }, zoom: 1, selected: null, highlight: null, fitted: false, around: null };
      this.addresses = { segment: null };
      this.checked = null;
    }
    this.siteId = siteId;
    if (this.tab === "overview") this.tab = "topology";
    if (devicePath) this.focus(devicePath);
    else this.render();
    // The tab's title names the network.
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }

  /** All networks at once: a box each, a line for each link between them. */
  showOverview(): void {
    this.tab = "overview";
    this.render();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }
  getIcon(): string {
    return "network";
  }

  async onOpen(): Promise<void> {
    // Ctrl/Cmd+Z undoes the plugin's last edit, except while typing, where it undoes the typing.
    this.registerDomEvent(this.contentEl, "keydown", (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      void this.undo();
    });
    this.render();
  }

  async undo(): Promise<void> {
    new Notice(await this.plugin.store.undoLast());
    this.render();
  }

  /** The search box, over the network as it is now. */
  openSearch(): void {
    const ctx = this.context();
    // Each action reads the network afresh: a hit in another network switches to it first.
    new SearchModal(this.app, ctx.sites, ctx.net.site.id, {
      site: (siteId) => this.openSite(siteId),
      device: (path, isPanel) => (isPanel ? ctx.open(path) : this.focus(path)),
      segment: (path) => {
        // A segment is shown by lighting it on the diagram, the way its legend chip does.
        const s = this.context().net.segments.find((x) => x.path === path);
        this.topo.highlight = s ? segmentKey(s) : null;
        this.topo.selected = null;
        this.tab = "topology";
        this.render();
      },
      free: (hit) =>
        new DeviceModal(this.app, this.plugin.store, this.context().net, this.plugin.settings.deviceTypes, () => this.render(), null, { ip: hit.ip, segment: hit.segment }).open(),
    }).open();
  }

  /** Switch to a tab, e.g. from a command. */
  showTab(tab: Tab): void {
    this.tab = tab;
    this.render();
  }

  /** Show a device on the diagram — used by every "◎" and cross-link in the other tabs. */
  focus(path: string): void {
    this.topo.selected = path;
    this.tab = "topology";
    this.render();
  }

  /** The diagram as it's laid out now, saved as an image beside the export notes. */
  async saveImage(format: "svg" | "png"): Promise<string | null> {
    const ctx = this.context();
    const s = this.plugin.settings;
    const topo = buildTopology(drawnNetwork(ctx.net, this.topo), {
      mode: this.topo.mode,
      nodeSpacing: s.nodeSpacing,
      levelSpacing: s.levelSpacing,
      showInternet: s.showInternet,
      types: s.deviceTypes,
      includeRetired: s.includeRetired,
    });
    return saveDiagram(this.contentEl, ctx, topo, this.topo.mode, format);
  }

  private context(): ViewContext {
    const store = this.plugin.store;
    const net = store.network(this.siteId);
    // A network whose folder has gone shows the main one; forget it so the tab stops asking.
    if (this.siteId && net.site.id !== this.siteId) this.siteId = null;
    if (this.checked?.net !== net) {
      const own = findIssues(net, { types: this.plugin.settings.deviceTypes, includeRetired: this.plugin.settings.includeRetired });
      this.checked = { net, issues: shownIssues([...own, ...store.crossIssuesFor(net.site.id)], this.plugin.settings) };
    }
    const issues = this.checked.issues;
    const byPath = new Map<string, Issue[]>();
    for (const issue of issues) {
      for (const path of [issue.path, issue.otherPath]) {
        if (!path) continue;
        byPath.set(path, [...(byPath.get(path) ?? []), issue]);
      }
    }
    return {
      app: this.app,
      store: this.plugin.store,
      settings: this.plugin.settings,
      net,
      sites: store.sites(),
      links: store.links(),
      issues,
      openSite: (siteId: string, devicePath?: string | null) => this.openSite(siteId, devicePath ?? null),
      open: (path: string) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
      },
      focus: (path: string) => this.focus(path),
      refresh: () => this.render(),
      saveSettings: () => this.plugin.saveSettings(),
      colourOf: (segment: Segment | null) => colourFor(net, segment),
      issuesFor: (path: string) => byPath.get(path) ?? [],
      edit: (device: Device) =>
        new DeviceModal(this.app, this.plugin.store, net, this.plugin.settings.deviceTypes, () => this.render(), device).open(),
    };
  }

  render(): void {
    const root = this.contentEl;
    // A redraw follows every edit to a device; starting again from the top of a long table each
    // time meant scrolling back to the row just changed. The body scrolls, and is rebuilt.
    const before = root.querySelector<HTMLElement>(".brewin-lan-body");
    if (before) this.scrollByTab.set(this.tab, before.scrollTop);
    // A vault change redraws everything, which would take the cursor out of a field mid-typing
    // (the calculator's). A field that sets data-focus-key gets it back, caret and all.
    const active = activeDocument.activeElement;
    const keep =
      active?.instanceOf(HTMLInputElement) && root.contains(active) && active.dataset.focusKey
        ? { key: active.dataset.focusKey, start: active.selectionStart, end: active.selectionEnd }
        : null;
    root.empty();
    root.addClass("brewin-lan");
    const ctx = this.context();
    this.draw(root, ctx);
    const after = root.querySelector<HTMLElement>(".brewin-lan-body");
    if (after && this.tab !== "topology") after.scrollTop = this.scrollByTab.get(this.tab) ?? 0;
    if (keep) {
      const field = root.querySelector<HTMLInputElement>(`input[data-focus-key="${keep.key}"]`);
      if (field) {
        field.focus();
        field.setSelectionRange(keep.start, keep.end);
      }
    }
  }

  /** The other networks: switch here, open one in a tab of its own, or see them all at once. */
  private pickNetwork(ev: MouseEvent, ctx: ViewContext): void {
    const menu = new Menu();
    for (const s of ctx.sites) {
      const current = this.tab !== "overview" && s.site.id === ctx.net.site.id;
      menu.addItem((i) =>
        i
          .setTitle(`${s.site.name} · ${s.net.devices.length} device${s.net.devices.length === 1 ? "" : "s"}`)
          .setIcon("network")
          .setChecked(current)
          .onClick(() => this.openSite(s.site.id))
      );
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("All networks").setIcon("waypoints").setChecked(this.tab === "overview").onClick(() => this.showOverview()));
    for (const s of ctx.sites) {
      if (s.site.id === ctx.net.site.id && this.tab !== "overview") continue;
      menu.addItem((i) => i.setTitle(`Open ${s.site.name} in a new tab`).setIcon("square-plus").onClick(() => void this.plugin.openSite(s.site.id, true)));
    }
    showMenuAt(menu, ev);
  }

  /** ⋯: undo, the tabs that aren't in the strip, and the diagram as a picture. */
  private moreItems(tabs: typeof TABS): MoreItem[] {
    const items: MoreItem[] = [];
    const step = this.plugin.store.undo.peek();
    if (step) items.push({ title: `Undo ${stepLabel(step)}`, icon: "undo-2", run: () => void this.undo() });
    for (const t of tabs) if (t.more) items.push({ title: t.label, icon: t.icon, run: () => this.showTab(t.id) });
    if (this.tab === "topology" && this.plugin.settings.exportsOn) {
      const save = (format: "png" | "svg") => () =>
        void this.saveImage(format).then((path) => {
          if (path) this.context().open(path);
        });
      items.push({ title: "Save the map as a PNG", icon: "image", run: save("png") });
      items.push({ title: "Save the map as an SVG", icon: "file-code", run: save("svg") });
    }
    return items;
  }

  private addMenu(ev: MouseEvent, ctx: ViewContext): void {
    const menu = new Menu();
    const { store, settings } = this.plugin;
    const again = (): void => this.render();
    menu.addItem((i) => i.setTitle("New device").setIcon("server").onClick(() => new DeviceModal(this.app, store, ctx.net, settings.deviceTypes, again).open()));
    menu.addItem((i) => i.setTitle("New VLAN or subnet").setIcon("network").onClick(() => new SegmentModal(this.app, store, again, ctx.net.site).open()));
    if (settings.importOn) {
      menu.addItem((i) =>
        i
          .setTitle("Import from a scan or lease list")
          .setIcon("clipboard-paste")
          .onClick(() => new ImportModal(this.app, store, ctx.net, settings.deviceTypes, again, (p) => ctx.open(p)).open())
      );
    }
    menu.addItem((i) => i.setTitle("New network").setIcon("folder-plus").onClick(() => new NewSiteModal(this.app, store, ctx.sites, (site) => this.openSite(site.id)).open()));
    showMenuAt(menu, ev);
  }

  private draw(root: HTMLElement, ctx: ViewContext): void {
    const s = this.plugin.settings;
    const many = ctx.sites.length > 1;
    const shown = TABS.filter((t) => (t.id !== "power" || s.powerOn) && (t.id !== "rules" || s.rulesOn) && (t.id !== "health" || s.healthOn) && (t.id !== "export" || s.exportsOn) && (t.id !== "report" || s.reportsOn) && (t.id !== "calculator" || s.calculatorOn));
    if (this.tab === "overview" && !many) this.tab = "topology";
    if (this.tab !== "overview" && !shown.some((t) => t.id === this.tab)) this.tab = "topology";

    // ── Bar: the network, search, everything else, ＋ ────────────────────────
    const name = this.tab === "overview" ? "All networks" : ctx.net.site.name;
    const bar = viewBar(root, many ? "" : name);
    if (many) {
      const pick = (bar.firstElementChild as HTMLElement).createEl("button", { cls: "clickable-icon brewin-lan-pick-net", attr: { "aria-label": `${name}. Choose another network`, "aria-haspopup": "menu" } });
      pick.createSpan({ cls: "brewin-lan-pick-name", text: name });
      setIcon(pick.createSpan({ cls: "brewin-lan-pick-icon" }), "chevron-down");
      pick.addEventListener("click", (ev) => this.pickNetwork(ev, ctx));
    }
    iconBtn(bar, "search", "Search the network", () => this.openSearch());
    if (this.moreItems(shown).length) moreBtn(bar, "More for LAN", () => this.moreItems(shown));
    addBtn(bar, "Add a device, VLAN or network", (ev) => this.addMenu(ev, ctx));

    // ── Tabs ─────────────────────────────────────────────────────────────────
    const tabs = root.createDiv({ cls: "brewin-lan-tabs" });
    const counts = countBySeverity(ctx.issues);
    for (const tab of shown) {
      const button = tabs.createEl("button", { cls: "brewin-lan-tab" + (this.tab === tab.id ? " is-on" : "") + (tab.more ? " is-more" : "") });
      button.createSpan({ text: tab.label });
      if (tab.id === "health" && counts.error + counts.warn > 0) {
        button.createSpan({ cls: `brewin-lan-tab-badge is-${counts.error ? "error" : "warn"}`, text: String(counts.error || counts.warn) });
      }
      button.addEventListener("click", () => this.showTab(tab.id));
    }

    // ── Body ───────────────────────────────────────────────────────────────────
    const body = root.createDiv({ cls: `brewin-lan-body is-${this.tab}` });
    switch (this.tab) {
      case "topology":
        renderTopology(body, ctx, this.topo, () => {
          this.topo.mode = this.topo.mode === "tree" ? "vlan" : "tree";
          this.topo.fitted = false;
          this.render();
        });
        break;
      case "devices":
        renderDevices(body, ctx, this.filters);
        break;
      case "addresses":
        renderAddresses(body, ctx, this.addresses);
        break;
      case "rules":
        renderRules(body, ctx);
        break;
      case "power":
        renderPower(body, ctx);
        break;
      case "health":
        renderHealth(body, ctx, this.health, () => this.render());
        break;
      case "report":
        renderReport(body, ctx, this.reportState);
        break;
      case "export":
        renderExport(body, ctx, this.exportState);
        // Remembered for next time, since it is nearly always the same export wanted twice.
        if (this.plugin.settings.lastExport !== this.exportState.format) {
          this.plugin.settings.lastExport = this.exportState.format;
          void this.plugin.saveSettings();
        }
        break;
      case "calculator":
        renderCalculator(body, ctx, this.calc);
        break;
      case "overview":
        renderOverview(body, ctx, (id) => this.openSite(id), (siteId, path) => this.openSite(siteId, path));
        break;
    }
  }
}
