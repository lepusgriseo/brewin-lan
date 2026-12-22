import { App, getAllTags, Notice, Plugin, SuggestModal, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { NewSiteModal } from "./sitesTab";
import { Network } from "./network";
import { SiteNet } from "./sites";
import { hasTag } from "./parse";
import { BrewinLanSettings, BrewinLanSettingTab, migrateSettings } from "./settings";
import { LanStore } from "./lanStore";
import { LAN_VIEW_TYPE, LanView } from "./lanView";
import { DeviceModal } from "./deviceModal";
import { SegmentModal } from "./segmentModal";
import { ImportModal } from "./importModal";
import { findIssues, countBySeverity, shownIssues } from "./health";

export default class BrewinLanPlugin extends Plugin {
  settings!: BrewinLanSettings;
  store!: LanStore;
  private refreshQueued = false;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.store = new LanStore(this.app, this.settings);

    this.registerView(LAN_VIEW_TYPE, (leaf: WorkspaceLeaf) => new LanView(leaf, this));
    this.addRibbonIcon("network", "Brewin: LAN", () => void this.activate());

    this.addCommand({ id: "open", name: "Open LAN", callback: () => void this.activate() });
    this.addCommand({
      id: "new-device",
      name: "New device",
      callback: () => new DeviceModal(this.app, this.store, this.currentNet(), this.settings.deviceTypes, () => this.refreshViews()).open(),
    });
    this.addCommand({
      id: "new-segment",
      name: "New VLAN or subnet",
      callback: () => new SegmentModal(this.app, this.store, () => this.refreshViews(), this.currentNet().site).open(),
    });
    this.addCommand({
      id: "import",
      name: "Import devices from a scan or lease list",
      checkCallback: (checking) => {
        if (!this.settings.importOn) return false;
        if (!checking)
          new ImportModal(this.app, this.store, this.currentNet(), this.settings.deviceTypes, () => this.refreshViews(), (path) => {
            const f = this.app.vault.getAbstractFileByPath(path);
            if (f instanceof TFile) void this.app.workspace.getLeaf(false).openFile(f);
          }).open();
        return true;
      },
    });
    for (const format of ["png", "svg"] as const) {
      this.addCommand({
        id: `save-diagram-${format}`,
        name: `Save the diagram as ${format.toUpperCase()}`,
        checkCallback: (checking) => {
          if (!this.settings.exportsOn) return false;
          if (checking) return true;
          void (async () => {
            await this.activate();
            const view = this.lastView();
            if (view) {
              const path = await view.saveImage(format);
              if (path) await this.app.workspace.openLinkText(path, "", true);
            }
          })();
          return true;
        },
      });
    }
    this.addCommand({
      id: "make-report",
      name: "Make a network report",
      checkCallback: (checking) => {
        if (!this.settings.reportsOn) return false;
        if (checking) return true;
        void this.activate().then(() => this.lastView()?.showTab("report"));
        return true;
      },
    });
    this.addCommand({
      id: "undo",
      name: "Undo the last edit made from the LAN views",
      callback: () => {
        void this.store.undoLast().then((msg) => {
          new Notice(msg);
          this.refreshViews();
        });
      },
    });
    this.addCommand({
      id: "search",
      name: "Search the network",
      callback: () => {
        void (async () => {
          await this.activate();
          const view = this.app.workspace.getLeavesOfType(LAN_VIEW_TYPE)[0]?.view;
          if (view instanceof LanView) view.openSearch();
        })();
      },
    });
    this.addCommand({
      id: "subnet-calculator",
      name: "Open the subnet calculator",
      checkCallback: (checking) => {
        if (!this.settings.calculatorOn) return false;
        if (!checking) void this.activate().then((view) => view?.showTab("calculator"));
        return true;
      },
    });
    this.addCommand({
      id: "check",
      name: "Check the network",
      checkCallback: (checking) => {
        if (!this.settings.healthOn) return false;
        if (checking) return true;
        // Every network; an issue between two networks is listed under both, so it's counted once.
        const sites = this.store.sites();
        const seen = new Set<string>();
        const issues = sites
          .flatMap(({ site, net }) =>
            shownIssues([...findIssues(net, { types: this.settings.deviceTypes, includeRetired: this.settings.includeRetired }), ...this.store.crossIssuesFor(site.id)], this.settings)
          )
          .filter((i) => {
            const key = i.code.startsWith("cross-") ? `${i.code}|${i.message}` : `${i.code}|${i.path}|${i.message}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        const { error, warn, info } = countBySeverity(issues);
        const scope = sites.length > 1 ? `LAN (${sites.length} networks)` : "LAN";
        new Notice(
          error + warn === 0
            ? `${scope}: nothing contradictory. ${info} gap${info === 1 ? "" : "s"} noted.`
            : `${scope}: ${error} contradiction${error === 1 ? "" : "s"}, ${warn} disagreement${warn === 1 ? "" : "s"}, ${info} gap${info === 1 ? "" : "s"}.`
        );
        void this.activate();
        return true;
      },
    });
    this.addCommand({
      id: "open-network",
      name: "Open a network in a new tab",
      callback: () =>
        new SitePicker(this.app, this.store.sites(), (s) => void this.openSite(s.site.id, true)).open(),
    });
    this.addCommand({
      id: "all-networks",
      name: "Show all networks",
      checkCallback: (checking) => {
        if (this.store.sites().length < 2) return false;
        if (!checking) void this.activate().then((view) => view?.showOverview());
        return true;
      },
    });
    this.addCommand({
      id: "new-network",
      name: "New network",
      callback: () =>
        new NewSiteModal(this.app, this.store, this.store.sites(), (site) => void this.openSite(site.id, false)).open(),
    });
    this.addCommand({
      id: "adopt",
      name: "Mark this note as a device",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && file.extension === "md";
        if (ok && !checking) {
          void this.store.adoptNote(file.path).then(() => {
            new Notice(`${file.basename} is now a ${this.settings.deviceTag}.`);
            this.refreshViews();
          });
        }
        return ok;
      },
    });

    this.addSettingTab(new BrewinLanSettingTab(this.app, this));

    // Only a device or segment note moves the diagram. Every other edit in the vault used to re-read
    // every note twice and redraw the view, resetting whatever it was scrolled to.
    const onChange = (file: TAbstractFile, oldPath?: string) => {
      if (!this.isOurs(file) && !(oldPath && this.store.knows(oldPath))) return;
      this.store.invalidate();
      this.queueRefresh();
    };
    this.registerEvent(this.app.metadataCache.on("changed", (file) => onChange(file)));
    this.registerEvent(this.app.vault.on("create", (file) => onChange(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => onChange(file)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => onChange(file, oldPath)));
  }

  /**
   * Whether a note is a device or a segment — by folder, by tag (HomePi lives in Home Lab), or
   * because it was one when last read and has just stopped being one.
   */
  private isOurs(file: TAbstractFile): boolean {
    const s = this.settings;
    const path = file.path;
    const inside = (folder: string) => {
      const root = folder.replace(/\/+$/, "");
      return root !== "" && (path === root + ".md" || path.startsWith(root + "/"));
    };
    // Anything under the networks folder: a note in any network, or a folder that makes a new one.
    if (inside(s.devicesFolder) || inside(s.segmentsFolder) || inside(this.store.root())) return true;
    if (this.store.knows(path)) return true;
    if (!(file instanceof TFile)) return false;
    const cache = this.app.metadataCache.getFileCache(file);
    const tags = cache ? getAllTags(cache) ?? [] : [];
    return hasTag(tags, s.deviceTag) || hasTag(tags, s.segmentTag);
  }

  onunload(): void {
    // Leaves are cleaned up by Obsidian; the plugin holds nothing else.
  }

  async activate(): Promise<LanView | null> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(LAN_VIEW_TYPE)[0];
    if (!leaf) {
      // The topology wants the width, so this opens in the main area rather than the sidebar.
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: LAN_VIEW_TYPE, active: true });
    }
    // Awaited: a tab restored in the background is a placeholder until it's revealed.
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof LanView ? leaf.view : null;
  }

  /** The LAN tab used last, if one is open — what "New device" and the others act on. */
  lastView(): LanView | null {
    const recent = this.app.workspace.getMostRecentLeaf();
    if (recent?.view instanceof LanView) return recent.view;
    const first = this.app.workspace.getLeavesOfType(LAN_VIEW_TYPE)[0]?.view;
    return first instanceof LanView ? first : null;
  }

  /** The network the last LAN tab shows, or the main one. */
  currentNet(): Network {
    return this.lastView()?.currentNet() ?? this.store.network();
  }

  /** Show a network: in the LAN tab already open, or in a new tab of its own beside it. */
  async openSite(siteId: string, newTab: boolean): Promise<void> {
    if (!newTab) {
      const view = await this.activate();
      view?.openSite(siteId);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: LAN_VIEW_TYPE, active: true, state: { site: siteId } });
    await this.app.workspace.revealLeaf(leaf);
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(LAN_VIEW_TYPE)) {
      if (leaf.view instanceof LanView) leaf.view.render();
    }
  }

  /** Coalesced, because a single edit in Obsidian fires several cache events. */
  private queueRefresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    window.setTimeout(() => {
      this.refreshQueued = false;
      this.refreshViews();
    }, 300);
  }

  async loadSettings(): Promise<void> {
    this.settings = migrateSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    // The store holds the settings object by reference, but its network was read under the old
    // folders, tags and device types.
    this.store.invalidate();
  }
}

/** Pick a network by name. */
class SitePicker extends SuggestModal<SiteNet> {
  constructor(app: App, private sites: SiteNet[], private choose: (s: SiteNet) => void) {
    super(app);
    this.setPlaceholder("Which network?");
  }
  getSuggestions(query: string): SiteNet[] {
    const q = query.trim().toLowerCase();
    return this.sites.filter((s) => s.site.name.toLowerCase().includes(q));
  }
  renderSuggestion(s: SiteNet, el: HTMLElement): void {
    el.createDiv({ text: s.site.name });
    el.createDiv({ cls: "brewin-lan-search-detail", text: `${s.net.devices.length} devices · ${s.site.folder || "vault root"}` });
  }
  onChooseSuggestion(s: SiteNet): void {
    this.choose(s);
  }
}
