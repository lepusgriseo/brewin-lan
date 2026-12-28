import { dressWindow, windowFoot } from "./ui";
import { App, Modal, Notice, Setting } from "obsidian";
import { LanStore } from "./lanStore";
import { isPd, POE_CLASSES, poeDraw } from "./power";
import { Device } from "./types";

/**
 * Records what a meter said.
 *
 * Deliberately separate from the datasheet fields: a measured figure and a rated figure are
 * different kinds of claim, and collapsing them would make it impossible to tell afterwards which
 * numbers in the model were ever checked against reality.
 */
export class PowerReadingModal extends Modal {
  private watts: number | null = null;
  private note = "";

  constructor(app: App, private store: LanStore, private device: Device, private onDone: () => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(`Power reading: ${this.device.title}`);
    const { contentEl } = this;
    dressWindow(this);

    const pd = isPd(this.device);
    contentEl.createEl("p", {
      cls: "brewin-lan-muted",
      text: pd
        ? "It takes PoE, so this counts against its switch's budget."
        : "Saved on the note, with the date.",
    });

    if (pd) {
      const current = poeDraw(this.device);
      if (current.source === "class") {
        const def = POE_CLASSES.find((c) => c.cls === this.device.power.poeClass);
        contentEl.createEl("p", {
          cls: "brewin-lan-muted",
          text: `Currently budgeted at the class ${def?.cls} maximum of ${def?.pse} W. A real reading is almost always lower, and frees headroom.`,
        });
      }
    }

    new Setting(contentEl)
      .setName("Watts")
      .setDesc("What the meter showed.")
      .addText((t) =>
        t.setPlaceholder("6.2").onChange((v) => {
          const n = Number(v.replace(/[^\d.]/g, ""));
          this.watts = v.trim() === "" || !Number.isFinite(n) ? null : n;
        })
      );

    new Setting(contentEl)
      .setName("Note")
      .setDesc("Such as idle, or under load.")
      .addText((t) =>
        t.onChange((v) => {
          this.note = v;
        })
      );

    windowFoot(this, "Log it", () => void this.save());
  }

  private async save(): Promise<void> {
    if (this.watts === null || this.watts < 0) {
      new Notice("Enter the reading in watts.");
      return;
    }
    await this.store.logPowerReading(this.device, this.watts, this.note);
    new Notice(`${this.device.title}: ${this.watts} W logged.`);
    this.close();
    this.onDone();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
