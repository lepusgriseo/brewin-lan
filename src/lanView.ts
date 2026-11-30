import { ItemView, Menu, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import { findIssues, countBySeverity } from "./health";
import { DeviceModal } from "./deviceModal";
import { SegmentModal } from "./segmentModal";
import { renderTopology, TopoState } from "./topologyTab";
import { renderDevices, DeviceFilters, DEFAULT_FILTERS } from "./devicesTab";
import { renderAddresses, AddressState } from "./addressesTab";
import { renderHealth } from "./healthTab";
import { renderPower } from "./powerTab";
import { renderExport, ExportState } from "./exportTab";
import { colourFor, ViewContext } from "./viewContext";
import type BrewinLanPlugin from "./main";
import { Device, Issue, Segment } from "./types";
import { Network } from "./network";

export const LAN_VIEW_TYPE = "brewin-lan";

type Tab = "topology" | "devices" | "addresses" | "power" | "health" | "export";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "topology", label: "Topology", icon: "git-fork" },
  { id: "devices", label: "Devices", icon: "list" },
  { id: "addresses", label: "Addresses", icon: "layout-grid" },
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
    this.topo = { mode: plugin.settings.layoutMode, pan: { x: 0, y: 0 }, zoom: 1, selected: null, highlight: null, fitted: false };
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
    this.render();
  }

  /** Show a device on the diagram — used by every "◎" and cross-link in the other tabs. */
  focus(path: string): void {
    this.topo.selected = path;
    this.tab = "topology";
    this.render();
  }

  private context(): ViewContext {
    const net = this.plugin.store.network();
    if (this.checked?.net !== net) {
      this.checked = { net, issues: findIssues(net, { types: this.plugin.settings.deviceTypes, includeRetired: this.plugin.settings.includeRetired }) };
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
    for (const tab of TABS) {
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
