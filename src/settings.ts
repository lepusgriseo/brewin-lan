import { App, PluginSettingTab, SettingDefinition, SettingDefinitionItem, SettingDefinitionPage } from "obsidian";
import { Defs, group, grouped, Heading, note, settingRow } from "./settingDefs";
import type BrewinLanPlugin from "./main";
import { LayoutMode } from "./topology";
import { DEFAULT_SETTINGS, FeatureSwitch, migrateSettings } from "./settingsData";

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

  private free(name: string, desc: string, key: "businessName" | "preparedBy" | "businessLogo" | "reportFooter", placeholder: string): SettingDefinition {
    return settingRow(name, desc, (s) =>
      s.addText((t) =>
        t.setPlaceholder(placeholder).setValue(this.plugin.settings[key]).onChange(async (v) => {
          this.plugin.settings[key] = v.trim();
          await this.plugin.saveSettings();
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
          .onChange(async (v) => {
            this.plugin.settings[key] = v;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          })
      )
    );
  }

  /** A row that saves and redraws the views; most settings change what the view shows. */
  private async saved(): Promise<void> {
    await this.plugin.saveSettings();
    this.plugin.refreshViews();
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const st = this.plugin.settings;
    const page = (name: string, desc: string, items: Defs, displayValue?: () => string): SettingDefinitionPage => ({
      type: "page",
      name,
      desc,
      ...(displayValue ? { displayValue } : {}),
      items: grouped(items),
    });
    const onlyWhen = (items: Defs, on: () => boolean): Defs => items.map((d) => (d instanceof Heading ? d : { ...d, visible: on }));
    // A feature's page: its switch on top, its settings below, shown only while it's on.
    const feature = (key: FeatureSwitch, title: string, desc: string, switchDesc: string, rest: Defs): SettingDefinitionPage => {
      const on = () => st[key];
      const sw = settingRow(title.replace(/^\S+\s/, ""), switchDesc, (row) =>
        row.addToggle((t) =>
          t.setValue(st[key]).onChange(async (v) => {
            st[key] = v;
            await this.saved();
            this.update();
          })
        )
      );
      return page(title, desc, [sw, ...onlyWhen(rest, on)], () => (on() ? "On" : "Off"));
    };

    const notes: Defs = [
      note("The network lives in notes: one per device, one per VLAN or subnet. Nothing is stored in " +
        "the plugin — it reads frontmatter, and writes it back when you assign an address or a port."),
      this.text("Device tag", "A note with this tag is a device. Nested tags count, so Network/Device/Static works too.", "deviceTag", "Network/Device"),
      this.text("Segment tag", "A note with this tag is a VLAN or a plain subnet.", "segmentTag", "Network/VLAN"),
      this.text("Devices folder", "Where the main network's device notes go. Notes already here count as devices if they carry an ip, mac or device field, tag or no tag. Its parent folder holds the networks: any folder in it with its own folder of this name (Lab/Devices) is another network.", "devicesFolder"),
      this.text("Segments folder", "Where the main network's VLAN and subnet notes go. Another network's are in its own folder of this name.", "segmentsFolder"),
      this.text("Hub note", "What the main network's new notes point `up:` at, and the main network's name. Another network's notes point at its own note (Lab/Lab).", "hubNote"),
    ];

    const diagram: Defs = [
      settingRow("Default layout", "The spine as a tree, or one band per VLAN. Both are switchable in the view.", (r) =>
        r.addDropdown((d) =>
          d
            .addOption("tree", "Tree — internet down to the leaves")
            .addOption("vlan", "VLAN bands — one row per segment")
            .setValue(st.layoutMode)
            .onChange(async (v) => {
              st.layoutMode = v as LayoutMode;
              await this.saved();
            })
        )
      ),
      this.slider("Device spacing", "Horizontal gap between devices.", "nodeSpacing", 60, 400),
      this.slider("Level spacing", "Vertical gap between tree levels or VLAN bands.", "levelSpacing", 60, 400),
      this.toggle("Draw the internet", "Adds a cloud above the routers, so the diagram starts where the line comes in.", "showInternet"),
      this.toggle("Include retired kit", "Off by default: a retired device's old address is documentation, not a clash with the thing that replaced it.", "includeRetired"),
      settingRow("Largest grid drawn", "A subnet with more addresses than this is listed in the Addresses tab rather than drawn cell by cell.", (r) =>
        r.addText((t) =>
          t.setValue(String(st.maxGridCells)).onChange(async (v) => {
            st.maxGridCells = clamp(Number(v), 64, 8192, DEFAULT_SETTINGS.maxGridCells);
            await this.saved();
          })
        )
      ),
    ];

    const general = [
      page("📁 Where the notes are", "The tags and folders that make a note a device or a segment.", notes),
      page("🗺 Diagram", "Layout, spacing, the internet cloud and retired kit.", diagram),
      page("🏷 Device types", "Icons, and which types other devices plug into.", this.typeRows()),
    ];

    const features = [
      feature("healthOn", "🩺 Health checks", "Contradictions, disagreements and gaps, with the fix where there's one.", "The Health tab, the flags on the diagram and in the device list, and the check command.", []),
      feature("powerOn", "🔌 Power and PoE", "Running cost, PoE budgets and power readings.", "The Power tab and its PoE checks. Off, the watts and readings stay in the notes.", [
        settingRow("Electricity unit rate", "Pence per kWh. The yearly cost figures are only as good as this — it is the one input nothing else can derive.", (r) =>
          r.addText((t) =>
            t.setValue(String(st.pencePerKwh)).onChange(async (v) => {
              const n = Number(v.replace(/[^\d.]/g, ""));
              st.pencePerKwh = Number.isFinite(n) && n > 0 ? n : DEFAULT_SETTINGS.pencePerKwh;
              await this.saved();
            })
          )
        ),
        settingRow("Currency symbol", undefined, (r) =>
          r.addText((t) =>
            t.setValue(st.currencySymbol).onChange(async (v) => {
              st.currencySymbol = v || DEFAULT_SETTINGS.currencySymbol;
              await this.saved();
            })
          )
        ),
      ]),
      feature("rulesOn", "🛡 Rules", "What may talk to what, segment by segment.", "The Rules tab and the check for rules naming no segment. Off, allow: and deny: stay in the segment notes.", []),
      feature("exportsOn", "📤 Exports", "dnsmasq, hosts, tables, the cable schedule and the diagram as an image.", "The Export tab, the diagram's image button and the save commands.", [
        this.text("Local domain", "Names are qualified with this in the hosts and dnsmasq exports.", "lanDomain", "home.arpa"),
      ]),
      feature("reportsOn", "📄 Customer reports", "A printable document of a network: diagram, addresses, devices, ports, cables.", "The Report tab and its command. Off, the notes and any reports already made stay as they are.", [
        this.free("Business name", "Printed on the cover and in the prepared-by line.", "businessName", "Quay IT"),
        this.free("Prepared by", "Your name, as the report's author.", "preparedBy", ""),
        this.free("Logo", "A vault path to an image, such as Assets/logo.png. Left empty, the cover has no logo.", "businessLogo", "Assets/logo.png"),
        this.free("Footer line", "A line at the end of the report, such as confidentiality wording.", "reportFooter", "Confidential: prepared for the customer named above"),
        note("Which sections a report has is chosen in the Report tab, and remembered. Credentials are never printed."),
      ]),
      feature("importOn", "📋 Import", "New device notes from a pasted DHCP lease list or nmap scan.", "The import item in the ＋ menu, and its command.", []),
      feature("changeLogOn", "📝 Change log", "A dated line in a device's note for each change made here.", "Changes made from the views are appended to the note's changes: list. Off, nothing new is logged; what's there stays.", []),
      feature("calculatorOn", "🧮 Subnet calculator", "IPv4 and IPv6: network, range, hosts, splitting and sizing.", "The Calculator tab and its command. It only reads; nothing is written to the notes.", []),
    ];
    return [group("General", general), group("Features", features)];
  }

  private toggle(name: string, desc: string, key: "showInternet" | "includeRetired"): SettingDefinition {
    return settingRow(name, desc, (r) =>
      r.addToggle((t) =>
        t.setValue(this.plugin.settings[key]).onChange(async (v) => {
          this.plugin.settings[key] = v;
          await this.saved();
        })
      )
    );
  }

  private typeRows(): Defs {
    const defs: Defs = [];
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
    return defs;
  }

  private newId: HTMLInputElement | null = null;
  private newLabel: HTMLInputElement | null = null;
  private newIcon: HTMLInputElement | null = null;
}
