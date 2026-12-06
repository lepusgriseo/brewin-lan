import { getAllTags, Notice, Plugin, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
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
      callback: () => new DeviceModal(this.app, this.store, this.store.network(), this.settings.deviceTypes, () => this.refreshViews()).open(),
    });
    this.addCommand({
      id: "new-segment",
      name: "New VLAN or subnet",
      callback: () => new SegmentModal(this.app, this.store, () => this.refreshViews()).open(),
    });
    this.addCommand({
      id: "import",
      name: "Import devices from a scan or lease list",
      checkCallback: (checking) => {
        if (!this.settings.importOn) return false;
        if (!checking)
          new ImportModal(this.app, this.store, this.store.network(), this.settings.deviceTypes, () => this.refreshViews(), (path) => {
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
            const view = this.app.workspace.getLeavesOfType(LAN_VIEW_TYPE)[0]?.view;
            if (view instanceof LanView) {
              const path = await view.saveImage(format);
              if (path) await this.app.workspace.openLinkText(path, "", true);
            }
          })();
          return true;
        },
      });
    }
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
      id: "check",
      name: "Check the network",
      checkCallback: (checking) => {
        if (!this.settings.healthOn) return false;
        if (checking) return true;
        const issues = shownIssues(findIssues(this.store.network(), { types: this.settings.deviceTypes, includeRetired: this.settings.includeRetired }), this.settings);
        const { error, warn, info } = countBySeverity(issues);
        new Notice(
          error + warn === 0
            ? `LAN: nothing contradictory. ${info} gap${info === 1 ? "" : "s"} noted.`
            : `LAN: ${error} contradiction${error === 1 ? "" : "s"}, ${warn} disagreement${warn === 1 ? "" : "s"}, ${info} gap${info === 1 ? "" : "s"}.`
        );
        void this.activate();
        return true;
      },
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
    if (inside(s.devicesFolder) || inside(s.segmentsFolder)) return true;
    if (this.store.knows(path)) return true;
    if (!(file instanceof TFile)) return false;
    const cache = this.app.metadataCache.getFileCache(file);
    const tags = cache ? getAllTags(cache) ?? [] : [];
    return hasTag(tags, s.deviceTag) || hasTag(tags, s.segmentTag);
  }

  onunload(): void {
    // Leaves are cleaned up by Obsidian; the plugin holds nothing else.
  }

  async activate(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(LAN_VIEW_TYPE)[0];
    if (!leaf) {
      // The topology wants the width, so this opens in the main area rather than the sidebar.
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: LAN_VIEW_TYPE, active: true });
    }
    void workspace.revealLeaf(leaf);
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
