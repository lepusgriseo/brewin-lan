import { stepLabel } from "./undo";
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

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "topology", label: "Topology", icon: "git-fork" },
  { id: "devices", label: "Devices", icon: "list" },
  { id: "addresses", label: "Addresses", icon: "layout-grid" },
  { id: "rules", label: "Rules", icon: "shield" },
  { id: "power", label: "Power", icon: "zap" },
  { id: "health", label: "Health", icon: "stethoscope" },
  { id: "export", label: "Export", icon: "file-down" },
  { id: "report", label: "Report", icon: "file-text" },
  { id: "calculator", label: "Calculator", icon: "calculator" },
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

  /**
   * The network this tab shows, and the way to the others: switch here, open one in a tab of its
   * own (to look at two side by side), see them all at once, or start a new one.
   */
  private drawPicker(toolbar: HTMLElement, ctx: ViewContext): void {
    const many = ctx.sites.length > 1;
    const pick = toolbar.createEl("button", { cls: "brewin-lan-chip brewin-lan-site-pick" + (many ? "" : " is-single") });
    const icon = pick.createSpan({ cls: "brewin-lan-tab-icon" });
    setIcon(icon, this.tab === "overview" ? "waypoints" : "network");
    pick.createSpan({ cls: "brewin-lan-site-name", text: this.tab === "overview" ? "All networks" : ctx.net.site.name });
    if (many) setIcon(pick.createSpan({ cls: "brewin-lan-site-caret" }), "chevron-down");
    pick.setAttr("aria-label", many ? `Network: ${this.tab === "overview" ? "all" : ctx.net.site.name}. Switch, open another in a tab, or add one` : "Networks: add another");
    pick.setAttr("aria-haspopup", "menu");
    pick.addEventListener("click", (ev) => {
      const menu = new Menu();
      for (const s of ctx.sites) {
        const current = this.tab !== "overview" && s.site.id === ctx.net.site.id;
        menu.addItem((i) =>
          i
            .setTitle(`${s.site.name} · ${s.net.devices.length} device${s.net.devices.length === 1 ? "" : "s"}`)
            .setIcon(current ? "check" : "network")
            .onClick(() => this.openSite(s.site.id))
        );
      }
      if (many) {
        menu.addSeparator();
        menu.addItem((i) => i.setTitle("All networks").setIcon("waypoints").onClick(() => this.showOverview()));
        for (const s of ctx.sites) {
          if (s.site.id === ctx.net.site.id && this.tab !== "overview") continue;
          menu.addItem((i) => i.setTitle(`Open ${s.site.name} in a new tab`).setIcon("square-plus").onClick(() => void this.plugin.openSite(s.site.id, true)));
        }
      }
      menu.addSeparator();
      menu.addItem((i) =>
        i
          .setTitle("New network…")
          .setIcon("folder-plus")
          .onClick(() => new NewSiteModal(this.app, this.plugin.store, ctx.sites, (site) => this.openSite(site.id)).open())
      );
      menu.showAtMouseEvent(ev);
    });
  }

  private draw(root: HTMLElement, ctx: ViewContext): void {

    // ── Toolbar ────────────────────────────────────────────────────────────────
    const toolbar = root.createDiv({ cls: "brewin-lan-toolbar" });
    this.drawPicker(toolbar, ctx);
    const tabs = toolbar.createDiv({ cls: "brewin-lan-tabs" });
    const counts = countBySeverity(ctx.issues);
    const s = this.plugin.settings;
    const shown = TABS.filter((t) => (t.id !== "power" || s.powerOn) && (t.id !== "rules" || s.rulesOn) && (t.id !== "health" || s.healthOn) && (t.id !== "export" || s.exportsOn) && (t.id !== "report" || s.reportsOn) && (t.id !== "calculator" || s.calculatorOn));
    if (this.tab === "overview" && ctx.sites.length < 2) this.tab = "topology";
    if (this.tab !== "overview" && !shown.some((t) => t.id === this.tab)) this.tab = "topology";
    for (const tab of shown) {
      const button = tabs.createEl("button", { cls: "brewin-lan-tab" + (this.tab === tab.id ? " is-on" : "") });
      const icon = button.createSpan({ cls: "brewin-lan-tab-icon" });
      setIcon(icon, tab.icon);
      button.createSpan({ text: tab.label });
      if (tab.id === "health" && counts.error + counts.warn > 0) {
        button.createSpan({ cls: `brewin-lan-tab-badge is-${counts.error ? "error" : "warn"}`, text: String(counts.error || counts.warn) });
      }
      if (tab.id === "devices") button.createSpan({ cls: "brewin-lan-tab-badge", text: String(ctx.net.devices.length) });
      button.addEventListener("click", () => {
        this.tab = tab.id;
        this.render();
      });
    }

    // One add button. On a phone the old row of chips — layout, device, VLAN, edit, refresh — was a
    // second toolbar under the tabs; the layout switch now sits with the zoom controls, editing with
    // the device it edits, and the refresh did nothing the view does not do on every edit.
    const step = this.plugin.store.undo.peek();
    if (step) {
      const undo = toolbar.createEl("button", { cls: "brewin-lan-icon-btn brewin-lan-find brewin-lan-undo" });
      setIcon(undo, "undo-2");
      undo.setAttr("aria-label", `Undo ${stepLabel(step)}`);
      undo.addEventListener("click", () => void this.undo());
    }

    const find = toolbar.createEl("button", { cls: "brewin-lan-icon-btn brewin-lan-find" });
    setIcon(find, "search");
    find.setAttr("aria-label", "Search the network");
    find.addEventListener("click", () => this.openSearch());

    const add = toolbar.createEl("button", { cls: "brewin-lan-icon-btn brewin-lan-add" });
    setIcon(add, "plus");
    add.setAttr("aria-label", "Add a device or a VLAN");
    add.addEventListener("click", (ev) => {
      const menu = new Menu();
      menu.addItem((i) =>
        i
          .setTitle("New device")
          .setIcon("server")
          .onClick(() => new DeviceModal(this.app, this.plugin.store, ctx.net, this.plugin.settings.deviceTypes, () => this.render()).open())
      );
      menu.addItem((i) =>
        i
          .setTitle("New VLAN or subnet")
          .setIcon("network")
          .onClick(() => new SegmentModal(this.app, this.plugin.store, () => this.render(), ctx.net.site).open())
      );
      if (s.importOn) menu.addItem((i) =>
        i
          .setTitle("Import from a scan or lease list")
          .setIcon("clipboard-paste")
          .onClick(() => new ImportModal(this.app, this.plugin.store, ctx.net, this.plugin.settings.deviceTypes, () => this.render(), (p) => ctx.open(p)).open())
      );
      menu.showAtMouseEvent(ev);
    });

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
