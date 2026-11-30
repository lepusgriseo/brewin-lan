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
    this.titleEl.setText(`Power reading — ${this.device.title}`);
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal");

    const pd = isPd(this.device);
    contentEl.createEl("p", {
      cls: "brewin-lan-muted",
      text: pd
        ? "This device takes PoE, so the reading is written to poe_watts: — the figure its switch's budget is charged."
        : "Written to watts_measured:, and dated in a Power log section in the note.",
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
      .setDesc("Optional — “idle”, “under load”, “with the camera streaming”.")
      .addText((t) =>
        t.onChange((v) => {
          this.note = v;
        })
      );

    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText("Log it")
        .setCta()
        .onClick(() => void this.save())
    );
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
