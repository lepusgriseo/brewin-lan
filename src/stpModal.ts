import { App, Modal, Notice, Setting } from "obsidian";
import { LanStore } from "./lanStore";
import { DEFAULT_PRIORITY, STP_LABEL, STP_MODES, StpMode } from "./switching";
import { Device } from "./types";

/**
 * Spanning tree on one switch: the mode it runs and its bridge priority. The priority is what
 * decides the root bridge, and the Health tab says which switch would win.
 */
export class StpModal extends Modal {
  private mode: StpMode | null;
  private priority: number | null;

  constructor(app: App, private store: LanStore, private device: Device, private onDone: () => void) {
    super(app);
    this.mode = device.stp.mode;
    this.priority = device.stp.priority;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal");
    contentEl.createEl("h3", { text: `Spanning tree on ${this.device.title}` });

    new Setting(contentEl).setName("Mode").addDropdown((d) => {
      d.addOption("", "— not recorded —");
      for (const m of STP_MODES) d.addOption(m, STP_LABEL[m]);
      d.setValue(this.mode ?? "").onChange((v) => (this.mode = v === "" ? null : (v as StpMode)));
    });

    new Setting(contentEl)
      .setName("Bridge priority")
      .setDesc("Lowest wins root bridge, then the lowest MAC. Give the core switch 4096 (or 0) and leave the others at the default.")
      .addDropdown((d) => {
        d.addOption("", "— not recorded —");
        for (let p = 0; p <= 61440; p += 4096) {
          const note = p === DEFAULT_PRIORITY ? " (default)" : p === 4096 ? " (usual for the core)" : p === 8192 ? " (usual for a backup root)" : "";
          d.addOption(String(p), `${p}${note}`);
        }
        const current = this.priority === null ? "" : String(this.priority);
        // A priority that isn't a valid step is kept, so saving doesn't quietly change it.
        if (current && !d.selectEl.querySelector(`option[value="${current}"]`)) d.addOption(current, `${current} (as written, not valid)`);
        d.setValue(current).onChange((v) => (this.priority = v === "" ? null : Number(v)));
      });

    const buttons = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttons.createEl("button", { text: "Save", cls: "mod-cta" }).addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    await this.store.setStp(this.device, { mode: this.mode, priority: this.priority });
    new Notice(`${this.device.title}: spanning tree updated.`);
    this.onDone();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
