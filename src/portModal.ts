import { App, Modal, Notice, Setting } from "obsidian";
import { LanStore } from "./lanStore";
import {
  CONNECTOR_GROUPS,
  CONNECTORS,
  describeStandard,
  findConnector,
  findStandard,
  mediumOfStandard,
  speedChoices,
  standardsFor,
} from "./ethernet";
import { formatPortList, formatSpeed, formatSpeeds, parsePortList, parseSpeeds, PortMedium, resolvePort } from "./ports";
import {
  ChannelMode,
  ChannelProtocol,
  describeChannel,
  featureLabel,
  MODE_LABEL,
  MODES,
  PORT_FEATURES,
  PROTOCOL_LABEL,
  protocolFrom,
} from "./switching";
import { Device } from "./types";

const OTHER = "__other__";

interface Choice {
  value: string;
  text: string;
}

/**
 * A `<select>` with option groups, which Obsidian's dropdown component can't make. Values not in
 * any group (what a note says that isn't in the catalogue) are kept as an "as written" choice, so
 * opening and saving a port never loses what was there.
 */
function groupedSelect(row: Setting, empty: string, groups: { label: string; choices: Choice[] }[], value: string, other: boolean): HTMLSelectElement {
  row.settingEl.addClass("brewin-lan-choice");
  return buildSelect(row.controlEl, empty, groups, value, other);
}

function buildSelect(parent: HTMLElement, empty: string, groups: { label: string; choices: Choice[] }[], value: string, other: boolean): HTMLSelectElement {
  const select = parent.createEl("select", { cls: "dropdown brewin-lan-select" });
  select.createEl("option", { value: "", text: empty });
  const known = new Set(groups.flatMap((g) => g.choices.map((c) => c.value)));
  if (value && !known.has(value)) select.createEl("option", { value, text: `${value} (as written)` });
  for (const g of groups) {
    if (!g.choices.length) continue;
    const og = select.createEl("optgroup", { attr: { label: g.label } });
    for (const c of g.choices) og.createEl("option", { value: c.value, text: c.text });
  }
  if (other) select.createEl("option", { value: OTHER, text: "Other (type it)…" });
  select.value = value;
  return select;
}

/**
 * Edit one port, or a range of them.
 *
 * Split the way the data is: **hardware** (what the port is made of) applies to every port named
 * and is written as a range, because that is how a switch is specified; **configuration** (access
 * or trunk, which VLAN, the protocols on it) is written per port; **port channel** is a bundle on
 * the device. A section left untouched is not written, so opening a port and saving only its
 * hardware never copies its VLAN onto the rest of the range.
 */
export class PortModal extends Modal {
  private ports: number[];
  private medium: PortMedium | null;
  private connector: string;
  private standard: string;
  private speeds: string;
  private poe: boolean | null;
  private hardwareLabel: string;

  private mode: "access" | "trunk" | null;
  private vlan: number | null;
  private allowed: string;
  private configLabel: string;
  private features: Set<string>;
  private voiceVlan: number | null;
  private shutdown: boolean;
  private configTouched = false;

  /** "none", an existing channel's id, or "new". */
  private channel: string;
  private protocol: ChannelProtocol | null;
  private chMode: ChannelMode | null;
  private chLabel: string;
  private channelTouched = false;

  private mediumDropdown: HTMLSelectElement | null = null;
  private standardSlot!: HTMLElement;
  private speedsSlot!: HTMLElement;

  constructor(app: App, private store: LanStore, private device: Device, port: number, private onDone: () => void) {
    super(app);
    const resolved = resolvePort(device, port);
    const group = device.portGroups.find((g) => g.ports.includes(port));
    // Editing a port that shares a group opens on the whole group: changing "the 2.5G ports" is
    // the common intent, and narrowing it is one edit of the field.
    this.ports = group ? [...group.ports] : [port];
    this.medium = group?.medium ?? resolved.medium;
    this.connector = group?.connector ?? resolved.connector ?? "";
    this.standard = group?.standard ?? resolved.standard ?? "";
    this.speeds = formatSpeeds(group?.speeds ?? device.portConfig.find((c) => c.port === port)?.speeds ?? []);
    this.poe = group?.poe ?? (device.poePorts.includes(port) ? true : null);
    this.hardwareLabel = group?.label ?? "";

    const config = device.portConfig.find((c) => c.port === port);
    this.mode = config?.mode ?? null;
    this.vlan = config?.vlan ?? null;
    this.allowed = (config?.allowed ?? []).join(", ");
    this.configLabel = config?.label ?? "";
    this.features = new Set(config?.features ?? []);
    this.voiceVlan = config?.voiceVlan ?? null;
    this.shutdown = config?.shutdown ?? false;

    const ch = resolved.channel;
    this.channel = ch ? String(ch.id) : "none";
    this.protocol = ch?.protocol ?? null;
    this.chMode = ch?.mode ?? null;
    this.chLabel = ch?.label ?? "";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal");
    contentEl.createEl("h3", { text: `Ports on ${this.device.title}` });

    new Setting(contentEl)
      .setName("Ports")
      .setDesc("One port, a range like 1-8, or a list like 1,3,5. Everything below applies to all of them.")
      .addText((t) =>
        t.setValue(formatPortList(this.ports)).onChange((v) => {
          this.ports = parsePortList(v);
        })
      );

    this.drawHardware(contentEl);
    this.drawConfig(contentEl);
    this.drawChannel(contentEl);

    const buttons = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttons.createEl("button", { text: "Save", cls: "mod-cta" }).addEventListener("click", () => void this.save());
  }

  // ── Hardware ─────────────────────────────────────────────────────────────────

  private drawHardware(el: HTMLElement): void {
    el.createEl("h4", { text: "Hardware" });

    const connector = new Setting(el).setName("Connector").setDesc("The socket: a jack, a module cage, a fibre connector, or a cable in a cage.");
    const otherConnector = new Setting(el).setName("Connector, as written").addText((t) =>
      t.setPlaceholder("e.g. SFP+").setValue(this.connector).onChange((v) => {
        this.connector = v.trim();
        this.redrawStandard();
        this.redrawSpeeds();
      })
    );
    otherConnector.settingEl.addClass("brewin-lan-hidden");
    const select = groupedSelect(
      connector,
      "— not recorded —",
      CONNECTOR_GROUPS.map((g) => ({ label: g.label, choices: CONNECTORS.filter((c) => c.kind === g.kind).map((c) => ({ value: c.id, text: `${c.id} — ${c.hint}` })) })),
      findConnector(this.connector)?.id ?? this.connector,
      true
    );
    select.setAttr("aria-label", "Connector");
    select.addEventListener("change", () => {
      if (select.value === OTHER) {
        otherConnector.settingEl.removeClass("brewin-lan-hidden");
        return;
      }
      otherConnector.settingEl.addClass("brewin-lan-hidden");
      this.connector = select.value;
      const c = findConnector(this.connector);
      // A cage stays as it was (copper or optic); a jack or a fibre connector says its medium.
      if (c && c.kind !== "cage" && !findStandard(this.standard)) this.setMedium(c.medium);
      this.redrawStandard();
      this.redrawSpeeds();
    });

    this.standardSlot = el.createDiv();
    this.redrawStandard();
    this.speedsSlot = el.createDiv();
    this.redrawSpeeds();

    new Setting(el)
      .setName("Presentation")
      .setDesc("Electrical or optical. Set by the standard when there is one; an SFP cage is read as optical unless it holds a copper module or a DAC.")
      .addDropdown((d) => {
        d.addOption("", "— not recorded —")
          .addOption("copper", "Electrical (copper)")
          .addOption("fibre", "Optical (fibre)")
          .setValue(this.medium ?? "")
          .onChange((v) => (this.medium = v === "" ? null : (v as PortMedium)));
        this.mediumDropdown = d.selectEl;
      });

    new Setting(el)
      .setName("PoE")
      .addDropdown((d) =>
        d
          .addOption("", "— not recorded —")
          .addOption("true", "Supplies power")
          .addOption("false", "No power")
          .setValue(this.poe === null ? "" : String(this.poe))
          .onChange((v) => (this.poe = v === "" ? null : v === "true"))
      );

    new Setting(el)
      .setName("Hardware label")
      .addText((t) => t.setPlaceholder("front panel, left bank…").setValue(this.hardwareLabel).onChange((v) => (this.hardwareLabel = v.trim())));
  }

  private setMedium(m: PortMedium | null): void {
    this.medium = m;
    if (this.mediumDropdown) this.mediumDropdown.value = m ?? "";
  }

  private redrawStandard(): void {
    const slot = this.standardSlot;
    slot.empty();
    const c = findConnector(this.connector);
    const row = new Setting(slot)
      .setName("Standard")
      .setDesc(this.standardDesc(c?.id ?? null));
    const other = new Setting(slot).setName("Standard, as written").addText((t) =>
      t.setPlaceholder("e.g. 10GBASE-SR").setValue(this.standard).onChange((v) => (this.standard = v.trim()))
    );
    other.settingEl.addClass("brewin-lan-hidden");
    const groups = standardsFor(this.connector || null).map((g) => ({
      label: formatSpeed(g.speed),
      choices: g.standards.map((s) => ({ value: s.name, text: `${s.name} — ${s.note}${s.ieee ? "" : " (not IEEE)"}` })),
    }));
    const select = groupedSelect(row, "— not recorded —", groups, findStandard(this.standard)?.name ?? this.standard, true);
    select.setAttr("aria-label", "Standard");
    select.addEventListener("change", () => {
      if (select.value === OTHER) {
        other.settingEl.removeClass("brewin-lan-hidden");
        return;
      }
      other.settingEl.addClass("brewin-lan-hidden");
      this.standard = select.value;
      row.setDesc(this.standardDesc(c?.id ?? null));
      const std = findStandard(this.standard);
      if (std) {
        this.setMedium(mediumOfStandard(std));
        // The standard's own speed, unless capable speeds already say it.
        if (!parseSpeeds(this.speeds).includes(std.speed)) this.speeds = formatSpeed(std.speed);
      }
      this.redrawSpeeds();
    });
  }

  /** What the chosen standard is, or what to pick. */
  private standardDesc(connector: string | null): string {
    const std = findStandard(this.standard);
    if (std) return describeStandard(std);
    return connector ? `The 802.3 physical layer, from those that fit ${connector}. For a cage, the module or cable in it.` : "The 802.3 physical layer it runs. Pick a connector first to narrow the list.";
  }

  private redrawSpeeds(): void {
    const slot = this.speedsSlot;
    slot.empty();
    const { usual, every } = speedChoices(this.connector || null, this.standard || null);
    const row = new Setting(slot)
      .setName("Capable speeds")
      .setDesc("What the port can negotiate. Copper falls back down the BASE-T ladder (10G copper also does 1G and 100M), so the top speed alone is usually enough; optics run only at what they say.");
    const other = new Setting(slot).setName("Speeds, as written").addText((t) =>
      t.setPlaceholder("1/2.5/5/10G").setValue(this.speeds).onChange((v) => (this.speeds = v.trim()))
    );
    other.settingEl.addClass("brewin-lan-hidden");
    const current = parseSpeeds(this.speeds).length ? formatSpeeds(parseSpeeds(this.speeds)) : this.speeds;
    const c = findConnector(this.connector);
    const std = findStandard(this.standard);
    const select = groupedSelect(
      row,
      "— not recorded —",
      [
        { label: std ? `For ${std.name}` : c ? `Usual for ${c.id}` : "Usual", choices: usual.map((v) => ({ value: v, text: v })) },
        { label: "Every Ethernet rate", choices: every.map((v) => ({ value: v, text: v })) },
      ],
      current,
      true
    );
    select.setAttr("aria-label", "Capable speeds");
    select.addEventListener("change", () => {
      if (select.value === OTHER) {
        other.settingEl.removeClass("brewin-lan-hidden");
        return;
      }
      other.settingEl.addClass("brewin-lan-hidden");
      this.speeds = select.value;
    });
  }

  // ── Configuration ────────────────────────────────────────────────────────────

  private drawConfig(el: HTMLElement): void {
    el.createEl("h4", { text: "Configuration" });
    el.createEl("p", { cls: "setting-item-description", text: "Written per port, for every port named above. Leave everything here empty to remove a port's configuration." });
    const touch = (): void => void (this.configTouched = true);

    new Setting(el).setName("Mode").addDropdown((d) =>
      d
        .addOption("", "— not recorded —")
        .addOption("access", "Access")
        .addOption("trunk", "Trunk")
        .setValue(this.mode ?? "")
        .onChange((v) => {
          this.mode = v === "" ? null : (v as "access" | "trunk");
          touch();
        })
    );

    new Setting(el)
      .setName("VLAN")
      .setDesc("The access VLAN, or a trunk's native VLAN.")
      .addText((t) =>
        t
          .setPlaceholder("20")
          .setValue(this.vlan === null ? "" : String(this.vlan))
          .onChange((v) => {
            this.vlan = v.trim() === "" ? null : Number(v) || null;
            touch();
          })
      );

    new Setting(el)
      .setName("Allowed VLANs")
      .setDesc("Trunks only. Empty means all.")
      .addText((t) =>
        t.setPlaceholder("1, 20, 30").setValue(this.allowed).onChange((v) => {
          this.allowed = v;
          touch();
        })
      );

    new Setting(el)
      .setName("Voice VLAN")
      .setDesc("For an IP phone with a computer behind it.")
      .addText((t) =>
        t
          .setPlaceholder("none")
          .setValue(this.voiceVlan === null ? "" : String(this.voiceVlan))
          .onChange((v) => {
            this.voiceVlan = v.trim() === "" ? null : Number(v) || null;
            touch();
          })
      );

    new Setting(el).setName("State").addDropdown((d) =>
      d
        .addOption("up", "Enabled")
        .addOption("down", "Shut down")
        .setValue(this.shutdown ? "down" : "up")
        .onChange((v) => {
          this.shutdown = v === "down";
          touch();
        })
    );

    // Protocols and guards: toggles, grouped, each with what it does on hover.
    const box = el.createDiv({ cls: "brewin-lan-features" });
    box.createDiv({ cls: "setting-item-name", text: "Protocols on the port" });
    box.createDiv({ cls: "setting-item-description", text: "Switched on here. Anything not ticked is simply not recorded." });
    const groups = [...new Set(PORT_FEATURES.map((f) => f.group))];
    for (const g of groups) {
      const row = box.createDiv({ cls: "brewin-lan-feature-group" });
      row.createSpan({ cls: "brewin-lan-muted", text: g });
      const chips = row.createDiv({ cls: "brewin-lan-chips" });
      for (const f of PORT_FEATURES.filter((x) => x.group === g)) this.featureChip(chips, f.id, f.label, f.hint, touch);
    }
    // A feature the note names that isn't in the list is kept, and can be switched off.
    const unknown = [...this.features].filter((id) => !PORT_FEATURES.some((f) => f.id === id));
    if (unknown.length) {
      const row = box.createDiv({ cls: "brewin-lan-feature-group" });
      row.createSpan({ cls: "brewin-lan-muted", text: "As written" });
      const chips = row.createDiv({ cls: "brewin-lan-chips" });
      for (const id of unknown) this.featureChip(chips, id, featureLabel(id), "written in the note", touch);
    }

    new Setting(el)
      .setName("Port label")
      .addText((t) =>
        t.setPlaceholder("to the office switch").setValue(this.configLabel).onChange((v) => {
          this.configLabel = v.trim();
          touch();
        })
      );
  }

  private featureChip(parent: HTMLElement, id: string, label: string, hint: string, touch: () => void): void {
    const on = this.features.has(id);
    const chip = parent.createEl("button", { cls: `brewin-lan-chip brewin-lan-feature${on ? " is-on" : ""}`, text: label, attr: { "aria-pressed": String(on), title: hint } });
    chip.addEventListener("click", () => {
      const now = !this.features.has(id);
      if (now) this.features.add(id);
      else this.features.delete(id);
      chip.toggleClass("is-on", now);
      chip.setAttr("aria-pressed", String(now));
      touch();
    });
  }

  // ── Port channel ─────────────────────────────────────────────────────────────

  private drawChannel(el: HTMLElement): void {
    el.createEl("h4", { text: "Port channel" });
    el.createEl("p", {
      cls: "setting-item-description",
      text: "Bundle the ports named above into one link (EtherChannel, LAG, bond). Record the channel on both devices; the uplink lands on one member at each end.",
    });
    const touch = (): void => void (this.channelTouched = true);
    const details = el.createDiv();

    const drawDetails = (): void => {
      details.empty();
      if (this.channel === "none") return;
      new Setting(details).setName("Protocol").addDropdown((d) => {
        d.addOption("", "— not recorded —");
        for (const p of Object.keys(PROTOCOL_LABEL) as ChannelProtocol[]) d.addOption(p, PROTOCOL_LABEL[p]);
        d.setValue(this.protocol ?? "").onChange((v) => {
          this.protocol = v === "" ? null : (v as ChannelProtocol);
          // Keep the mode only if it belongs to the new protocol.
          if (this.chMode && (!this.protocol || !MODES[this.protocol].includes(this.chMode))) this.chMode = this.protocol === "static" ? "on" : null;
          touch();
          drawDetails();
        });
      });
      const modes = this.protocol ? MODES[this.protocol] : (Object.keys(MODE_LABEL) as ChannelMode[]);
      new Setting(details)
        .setName("Mode")
        .setDesc("At least one end has to start the negotiation: active (LACP) or desirable (PAgP).")
        .addDropdown((d) => {
          d.addOption("", "— not recorded —");
          for (const m of modes) d.addOption(m, MODE_LABEL[m]);
          d.setValue(this.chMode ?? "").onChange((v) => {
            this.chMode = v === "" ? null : (v as ChannelMode);
            if (!this.protocol && this.chMode) this.protocol = protocolFrom(null, this.chMode);
            touch();
            drawDetails();
          });
        });
      new Setting(details).setName("Channel label").addText((t) =>
        t.setPlaceholder("to the core switch").setValue(this.chLabel).onChange((v) => {
          this.chLabel = v.trim();
          touch();
        })
      );
    };

    new Setting(el).setName("Member of").addDropdown((d) => {
      d.addOption("none", "Not in a channel");
      for (const c of this.device.portChannels) d.addOption(String(c.id), describeChannel(c, formatPortList));
      d.addOption("new", `New port channel (Po${Math.max(0, ...this.device.portChannels.map((c) => c.id)) + 1})`);
      d.setValue(this.channel).onChange((v) => {
        this.channel = v;
        const existing = this.device.portChannels.find((c) => String(c.id) === v);
        if (existing) {
          this.protocol = existing.protocol;
          this.chMode = existing.mode;
          this.chLabel = existing.label ?? "";
        } else if (v === "new") {
          this.protocol = "lacp";
          this.chMode = "active";
          this.chLabel = "";
        }
        touch();
        drawDetails();
      });
    });
    el.appendChild(details);
    drawDetails();
  }

  // ── Save ─────────────────────────────────────────────────────────────────────

  private async save(): Promise<void> {
    if (this.ports.length === 0) {
      new Notice("Name at least one port — 9, 1-8, or 1,3,5.");
      return;
    }
    const speeds = parseSpeeds(this.speeds);
    if (this.speeds && speeds.length === 0) {
      new Notice(`"${this.speeds}" is not a speed. Try 2.5G, 10G, or 10/100/1000.`);
      return;
    }
    await this.store.setPortHardware(this.device, this.ports, {
      medium: this.medium,
      connector: this.connector || null,
      speeds,
      standard: this.standard || null,
      poe: this.poe,
      label: this.hardwareLabel || null,
    });
    if (this.configTouched) {
      // Each write reads only its own block, so the device as opened is current for it.
      await this.store.setPortSetup(this.device, this.ports, {
        mode: this.mode,
        vlan: this.vlan,
        allowed: this.allowed
          .split(/[,\s]+/)
          .map((v) => Number(v))
          .filter((n) => Number.isFinite(n) && n > 0),
        label: this.configLabel || null,
        features: [...this.features],
        voiceVlan: this.voiceVlan,
        shutdown: this.shutdown,
      });
    }
    if (this.channelTouched) {
      const label = this.chLabel || null;
      await this.store.setChannelMembership(
        this.device,
        this.ports,
        this.channel === "none"
          ? { kind: "none" }
          : this.channel === "new"
            ? { kind: "new", protocol: this.protocol, mode: this.chMode, label }
            : { kind: "existing", id: Number(this.channel), protocol: this.protocol, mode: this.chMode, label }
      );
    }
    new Notice(`${this.device.title}: port${this.ports.length === 1 ? "" : "s"} ${formatPortList(this.ports)} updated.`);
    this.onDone();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
