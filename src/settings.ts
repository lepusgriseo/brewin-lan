import { App, PluginSettingTab, SettingDefinition, SettingDefinitionItem } from "obsidian";
import { Defs, grouped, heading, note, settingRow } from "./settingDefs";
import type BrewinLanPlugin from "./main";
import { LayoutMode } from "./topology";
import { DEFAULT_SETTINGS, migrateSettings } from "./settingsData";

export { DEFAULT_SETTINGS, SETTINGS_VERSION, migrateSettings } from "./settingsData";
export type { BrewinLanSettings } from "./settingsData";

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export class BrewinLanSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: BrewinLanPlugin) {
    super(app, plugin);
  }

  private text(name: string, desc: string, key: "deviceTag" | "segmentTag" | "devicesFolder" | "segmentsFolder" | "hubNote" | "lanDomain", placeholder = ""): SettingDefinition {
    return settingRow(name, desc, (s) =>
      s.addText((t) =>
        t
          .setPlaceholder(placeholder)
          .setValue(this.plugin.settings[key])
          .onChange(async (v) => {
            this.plugin.settings[key] = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          })
      )
    );
  }

  private slider(name: string, desc: string, key: "nodeSpacing" | "levelSpacing", min: number, max: number): SettingDefinition {
    return settingRow(name, desc, (r) =>
      r.addSlider((s) =>
        s
          .setLimits(min, max, 10)
          .setValue(this.plugin.settings[key])
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings[key] = v;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          })
      )
    );
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const defs: Defs = [];
    defs.push(note("The network lives in notes: one per device, one per VLAN or subnet. Nothing is stored in " +
        "the plugin — it reads frontmatter, and writes it back when you assign an address or a port."));

    defs.push(heading("Where the notes are"));
    defs.push(this.text("Device tag", "A note with this tag is a device. Nested tags count, so Network/Device/Static works too.", "deviceTag", "Network/Device"));
    defs.push(this.text("Segment tag", "A note with this tag is a VLAN or a plain subnet.", "segmentTag", "Network/VLAN"));
    this.text(
      "Devices folder",
      "Where new device notes are created. Notes already here count as devices if they carry an ip, mac or device field, tag or no tag.",
      "devicesFolder"
    );
    defs.push(this.text("Segments folder", "Where new VLAN/subnet notes are created.", "segmentsFolder"));
    defs.push(this.text("Hub note", "What new notes point `up:` at.", "hubNote"));

    defs.push(heading("Diagram"));
    defs.push(settingRow("Default layout", "The spine as a tree, or one band per VLAN. Both are switchable in the view.", (s) => s.addDropdown((d) =>
        d
          .addOption("tree", "Tree — internet down to the leaves")
          .addOption("vlan", "VLAN bands — one row per segment")
          .setValue(this.plugin.settings.layoutMode)
          .onChange(async (v) => {
            this.plugin.settings.layoutMode = v as LayoutMode;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          })
      )));
    defs.push(this.slider("Device spacing", "Horizontal gap between devices.", "nodeSpacing", 60, 400));
    defs.push(this.slider("Level spacing", "Vertical gap between tree levels or VLAN bands.", "levelSpacing", 60, 400));
    defs.push(settingRow("Draw the internet", "Adds a cloud above the routers, so the diagram starts where the line comes in.", (s) => s.addToggle((t) =>
        t.setValue(this.plugin.settings.showInternet).onChange(async (v) => {
          this.plugin.settings.showInternet = v;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
        })
      )));
    defs.push(settingRow("Include retired kit", "Off by default: a retired device's old address is documentation, not a clash with the thing that replaced it.", (s) => s.addToggle((t) =>
        t.setValue(this.plugin.settings.includeRetired).onChange(async (v) => {
          this.plugin.settings.includeRetired = v;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
        })
      )));

    defs.push(heading("Addresses and exports"));
    defs.push(this.text("Local domain", "Names are qualified with this in the hosts and dnsmasq exports.", "lanDomain", "home.arpa"));
    defs.push(settingRow("Largest grid drawn", "A subnet with more addresses than this is listed rather than drawn cell by cell.", (s) => s.addText((t) =>
        t.setValue(String(this.plugin.settings.maxGridCells)).onChange(async (v) => {
          this.plugin.settings.maxGridCells = clamp(Number(v), 64, 8192, DEFAULT_SETTINGS.maxGridCells);
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
        })
      )));

    defs.push(heading("Power"));
    defs.push(settingRow("Electricity unit rate", "Pence per kWh. The yearly cost figures are only as good as this — it is the one input nothing else can derive.", (s) => s.addText((t) =>
        t.setValue(String(this.plugin.settings.pencePerKwh)).onChange(async (v) => {
          const n = Number(v.replace(/[^\d.]/g, ""));
          this.plugin.settings.pencePerKwh = Number.isFinite(n) && n > 0 ? n : DEFAULT_SETTINGS.pencePerKwh;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
        })
      )));
    defs.push(settingRow("Currency symbol", undefined, (s) => s.addText((t) =>
        t.setValue(this.plugin.settings.currencySymbol).onChange(async (v) => {
          this.plugin.settings.currencySymbol = v || DEFAULT_SETTINGS.currencySymbol;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
        })
      )));

    defs.push(heading("Device types"));
    defs.push(note("Each type carries an icon and whether other devices can plug into it — the ones that can " +
        "form the spine of the topology. Icon names are Lucide's, the same set Obsidian uses."));

    this.plugin.settings.deviceTypes.forEach((type, index) => {
      defs.push(
        settingRow(type.label, `id: ${type.id}`, (r) => {
          r.settingEl.addClass("brewin-lan-type-row");
          r.addText((t) =>
            t
              .setPlaceholder("icon")
              .setValue(type.icon)
              .onChange(async (v) => {
                this.plugin.settings.deviceTypes[index].icon = v.trim() || "circle-dot";
                await this.plugin.saveSettings();
                this.plugin.refreshViews();
              })
          );
          r.addToggle((t) =>
            t
              .setTooltip("Other devices can plug into this")
              .setValue(type.hosts)
              .onChange(async (v) => {
                this.plugin.settings.deviceTypes[index].hosts = v;
                await this.plugin.saveSettings();
                this.plugin.refreshViews();
              })
          );
          r.addExtraButton((b) =>
            b
              .setIcon("trash")
              .setTooltip("Remove this type")
              .onClick(async () => {
                this.plugin.settings.deviceTypes.splice(index, 1);
                await this.plugin.saveSettings();
                this.plugin.refreshViews();
                this.update();
              })
          );
        })
      );
    });

    defs.push(settingRow("Add a type", "An id, a label and a Lucide icon — e.g. `projector`, Projector, projector.", (s) => s.addText((t) => t.setPlaceholder("id").then((c) => (this.newId = c.inputEl)))
.addText((t) => t.setPlaceholder("label").then((c) => (this.newLabel = c.inputEl)))
.addText((t) => t.setPlaceholder("icon").then((c) => (this.newIcon = c.inputEl)))
.addButton((b) =>
        b.setButtonText("Add").onClick(async () => {
          const id = (this.newId?.value ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-");
          if (!id || this.plugin.settings.deviceTypes.some((t) => t.id === id)) return;
          this.plugin.settings.deviceTypes.push({
            id,
            label: (this.newLabel?.value ?? "").trim() || id,
            icon: (this.newIcon?.value ?? "").trim() || "circle-dot",
            hosts: false,
          });
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
          this.update();
          if (this.newId) this.newId.value = "";
          if (this.newLabel) this.newLabel.value = "";
          if (this.newIcon) this.newIcon.value = "";
        })
      )));

    defs.push(settingRow("Restore the shipped types", "Puts back every default type, keeping any you have added.", (s) => s.addButton((b) =>
        b.setButtonText("Restore").onClick(async () => {
          this.plugin.settings.deviceTypes = migrateSettings({ ...this.plugin.settings, deviceTypes: [] }).deviceTypes;
          await this.plugin.saveSettings();
          this.plugin.refreshViews();
          this.update();
        })
      )));
    return grouped(defs);
  }

  private newId: HTMLInputElement | null = null;
  private newLabel: HTMLInputElement | null = null;
  private newIcon: HTMLInputElement | null = null;
}
