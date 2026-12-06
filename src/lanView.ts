import { stepLabel } from "./undo";
import { SearchModal } from "./searchModal";
import { buildTopology } from "./topology";
import { saveDiagram } from "./topoExport";
import { ItemView, Menu, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import { findIssues, countBySeverity, shownIssues } from "./health";
import { DeviceModal } from "./deviceModal";
import { SegmentModal } from "./segmentModal";
import { ImportModal } from "./importModal";
import { drawnNetwork, renderTopology, TopoState } from "./topologyTab";
import { renderDevices, DeviceFilters, DEFAULT_FILTERS } from "./devicesTab";
import { renderAddresses, AddressState } from "./addressesTab";
import { renderHealth } from "./healthTab";
import { renderRules } from "./rulesTab";
import { renderPower } from "./powerTab";
import { renderExport, ExportState } from "./exportTab";
import { colourFor, ViewContext } from "./viewContext";
import type BrewinLanPlugin from "./main";
import { Device, Issue, Segment } from "./types";
import { Network, segmentKey } from "./network";

export const LAN_VIEW_TYPE = "brewin-lan";

type Tab = "topology" | "devices" | "addresses" | "rules" | "power" | "health" | "export";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "topology", label: "Topology", icon: "git-fork" },
  { id: "devices", label: "Devices", icon: "list" },
  { id: "addresses", label: "Addresses", icon: "layout-grid" },
  { id: "rules", label: "Rules", icon: "shield" },
  { id: "power", label: "Power", icon: "zap" },
  { id: "health", label: "Health", icon: "stethoscope" },
  { id: "export", label: "Export", icon: "file-down" },
];

export class LanView extends ItemView {
  private tab: Tab = "topology";
  /** Kept across renders, so a vault change doesn't move the diagram or lose a filter. */
  private topo: TopoState;
  private filters: DeviceFilters = { ...DEFAULT_FILTERS };
  private addresses: AddressState = { segment: null };
  private exportState: ExportState;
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
    return "LAN";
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
    new SearchModal(this.app, ctx.net, {
      device: (path, isPanel) => (isPanel ? ctx.open(path) : this.focus(path)),
      segment: (path) => {
        // A segment is shown by lighting it on the diagram, the way its legend chip does.
        const s = ctx.net.segments.find((x) => x.path === path);
        this.topo.highlight = s ? segmentKey(s) : null;
        this.topo.selected = null;
        this.tab = "topology";
        this.render();
      },
      free: (hit) =>
        new DeviceModal(this.app, this.plugin.store, ctx.net, this.plugin.settings.deviceTypes, () => this.render(), null, { ip: hit.ip, segment: hit.segment }).open(),
    }).open();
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
    const net = this.plugin.store.network();
    if (this.checked?.net !== net) {
      this.checked = {
        net,
        issues: shownIssues(findIssues(net, { types: this.plugin.settings.deviceTypes, includeRetired: this.plugin.settings.includeRetired }), this.plugin.settings),
      };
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
      issues,
      open: (path: string) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
      },
      focus: (path: string) => this.focus(path),
      refresh: () => this.render(),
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
    root.empty();
    root.addClass("brewin-lan");
    const ctx = this.context();
    this.draw(root, ctx);
    const after = root.querySelector<HTMLElement>(".brewin-lan-body");
    if (after && this.tab !== "topology") after.scrollTop = this.scrollByTab.get(this.tab) ?? 0;
  }

  private draw(root: HTMLElement, ctx: ViewContext): void {

    // ── Toolbar ────────────────────────────────────────────────────────────────
    const toolbar = root.createDiv({ cls: "brewin-lan-toolbar" });
    const tabs = toolbar.createDiv({ cls: "brewin-lan-tabs" });
    const counts = countBySeverity(ctx.issues);
    const s = this.plugin.settings;
    const shown = TABS.filter((t) => (t.id !== "power" || s.powerOn) && (t.id !== "rules" || s.rulesOn) && (t.id !== "health" || s.healthOn) && (t.id !== "export" || s.exportsOn));
    if (!shown.some((t) => t.id === this.tab)) this.tab = "topology";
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
          .onClick(() => new SegmentModal(this.app, this.plugin.store, () => this.render()).open())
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
        renderHealth(body, ctx);
        break;
      case "export":
        renderExport(body, ctx, this.exportState);
        // Remembered for next time, since it is nearly always the same export wanted twice.
        if (this.plugin.settings.lastExport !== this.exportState.format) {
          this.plugin.settings.lastExport = this.exportState.format;
          void this.plugin.saveSettings();
        }
        break;
    }
  }
}
