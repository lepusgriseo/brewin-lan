import { choiceLabel, freePorts, uplinkChoices } from "./guide";
import { App, Modal, Notice, Setting } from "obsidian";
import { DeviceType, hostsOthers, isManageable } from "./deviceTypes";
import { normaliseMac, parseAddress } from "./ip";
import { nextFreeIn, Network, pathMatches, segmentKey, segmentLabel } from "./network";
import { Hardware, LanStore, NewDeviceFields } from "./lanStore";
import { Device, DeviceStatus, Segment } from "./types";

const STATUSES: DeviceStatus[] = ["active", "planned", "offline", "retired"];

/**
 * Create or edit a device.
 *
 * Editing writes field by field through the store rather than rewriting the note, so a device
 * note that also carries prose, extra interfaces or fields this plugin knows nothing about comes
 * through untouched.
 */
export class DeviceModal extends Modal {
  private fields: NewDeviceFields;
  private segment: Segment | null = null;
  private run: { cable: string; patch: string | null; patchPort: number | null };

  constructor(
    app: App,
    private store: LanStore,
    private net: Network,
    private types: DeviceType[],
    private onDone: () => void,
    /** Null to create. */
    private editing: Device | null = null,
    /** Prefill for "use this address", from the address map. */
    prefill: { ip?: string; segment?: Segment } = {}
  ) {
    super(app);
    const iface = editing?.ifaces[0];
    this.segment = prefill.segment ?? (editing ? this.net.placements.find((p) => p.device.path === editing.path)?.segment ?? null : null);
    this.fields = {
      title: editing?.title ?? "",
      type: editing?.type ?? "other",
      status: editing?.status ?? "active",
      ip: prefill.ip ?? iface?.ip ?? "",
      prefix: iface?.prefix ?? this.segment?.cidr?.prefix ?? null,
      mac: iface?.mac ?? "",
      vlan: iface?.vlan ?? null,
      assign: iface?.assign && iface.assign !== "unknown" ? iface.assign : "",
      // Kept as the path when it was written with one: that's what points at another network.
      uplink: editing?.uplinkPath ?? editing?.uplink ?? null,
      uplinkPort: editing?.uplinkPort ?? null,
      localPort: editing?.localPort ?? null,
      ports: editing?.ports ?? null,
      managed: editing?.managed ?? null,
      location: editing?.location ?? "",
      make: editing?.make ?? "",
      model: editing?.model ?? "",
      serial: editing?.serial ?? "",
      firmware: editing?.firmware ?? "",
      warranty: editing?.warranty ?? "",
    };
    this.run = { cable: editing?.cable ?? "", patch: editing?.patch ?? null, patchPort: editing?.patchPort ?? null };
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal");
    contentEl.createEl("h3", { text: this.editing ? `Edit ${this.editing.title}` : "New device" });

    if (!this.editing) {
      const name = contentEl.createEl("input", { type: "text", cls: "brewin-lan-modal-title", placeholder: "Device name (e.g. Living room TV)" });
      name.addEventListener("input", () => (this.fields.title = name.value));
      window.setTimeout(() => name.focus(), 0);
    }

    let portsSetting: Setting | null = null;
    let managedSetting: Setting | null = null;
    const syncPorts = (): void => {
      const hosts = this.types.find((t) => t.id === this.fields.type)?.hosts ?? false;
      portsSetting?.settingEl.toggleClass("brewin-lan-hidden", !hosts);
      // "Managed?" is only a question for the kinds of device where it changes what they can do.
      managedSetting?.settingEl.toggleClass("brewin-lan-hidden", !isManageable(this.fields.type, this.types));
    };

    new Setting(contentEl).setName("Type").addDropdown((d) => {
      this.types.forEach((t) => {
        d.addOption(t.id, t.label);
      });
      d.setValue(this.fields.type).onChange((v) => {
        this.fields.type = v;
        const type = this.types.find((t) => t.id === v);
        if (type?.defaultPorts && this.fields.ports === null) this.fields.ports = type.defaultPorts;
        if (!isManageable(v, this.types)) this.fields.managed = null;
        syncPorts();
      });
    });

    managedSetting = new Setting(contentEl)
      .setName("Managed?")
      .setDesc("An unmanaged switch cannot tag a frame, so it cannot carry a VLAN — which is worth knowing before planning one.")
      .addDropdown((d) =>
        d
          .addOption("", "— not recorded —")
          .addOption("true", "Managed (web UI, CLI or SNMP)")
          .addOption("false", "Unmanaged")
          .setValue(this.fields.managed === null ? "" : String(this.fields.managed))
          .onChange((v) => (this.fields.managed = v === "" ? null : v === "true"))
      );

    new Setting(contentEl).setName("Status").addDropdown((d) => {
      STATUSES.forEach((s) => {
        d.addOption(s, s);
      });
      d.setValue(this.fields.status).onChange((v) => (this.fields.status = v as DeviceStatus));
    });

    // ── Addressing ───────────────────────────────────────────────────────────
    let ipInput: HTMLInputElement | null = null;
    new Setting(contentEl)
      .setName("Segment")
      .setDesc("Which VLAN or subnet it lives on. Picking one offers the next free address.")
      .addDropdown((d) => {
        d.addOption("", "— none —");
        this.net.segments.forEach((s) => {
          d.addOption(segmentKey(s), segmentLabel(s));
        });
        d.setValue(this.segment ? segmentKey(this.segment) : "").onChange((v) => {
          this.segment = this.net.segments.find((s) => segmentKey(s) === v) ?? null;
          this.fields.vlan = this.segment?.vlanId ?? null;
          this.fields.prefix = this.segment?.cidr?.prefix ?? this.fields.prefix;
          fillUplinks();
          if (this.segment && ipInput && !ipInput.value) {
            const free = nextFreeIn(this.net, this.segment, { avoidPool: this.fields.assign !== "dhcp" });
            if (free) {
              ipInput.value = free;
              this.fields.ip = free;
            }
          }
        });
      });

    new Setting(contentEl)
      .setName("IPv4 address")
      .setDesc("With or without a prefix — the segment's is used when you leave it off.")
      .addText((t) => {
        ipInput = t.inputEl;
        t.setPlaceholder("192.168.0.42").setValue(this.fields.ip).onChange((v) => (this.fields.ip = v.trim()));
      })
      .addExtraButton((b) =>
        b
          .setIcon("wand")
          .setTooltip("Next free address in this segment")
          .onClick(() => {
            if (!this.segment) {
              new Notice("Pick a segment first.");
              return;
            }
            const free = nextFreeIn(this.net, this.segment, { avoidPool: this.fields.assign !== "dhcp" });
            if (!free) {
              new Notice("No free address left in that segment.");
              return;
            }
            this.fields.ip = free;
            if (ipInput) ipInput.value = free;
          })
      );

    new Setting(contentEl)
      .setName("Assignment")
      .setDesc("Static addresses are kept out of the DHCP pool when suggesting one.")
      .addDropdown((d) =>
        d
          .addOption("", "— unspecified —")
          .addOption("static", "Static")
          .addOption("dhcp", "DHCP")
          .addOption("reserved", "DHCP reservation")
          .setValue(this.fields.assign)
          .onChange((v) => (this.fields.assign = v))
      );

    new Setting(contentEl)
      .setName("MAC")
      .setDesc("Needed for a DHCP reservation, and for matching the device on the wire.")
      .addText((t) => t.setPlaceholder("02:ab:cd:12:34:56").setValue(this.fields.mac).onChange((v) => (this.fields.mac = v.trim())));

    // ── Where it plugs in ────────────────────────────────────────────────────
    //
    // A link has two ends and both are worth recording: the port it lands on at the far end, and
    // the port it leaves from here. Tracing a cable needs both, and the near port is occupied on
    // this device whether or not anything else knows about it.
    let portsRow: Setting | null = null;
    let uplinkSelect: HTMLSelectElement | null = null;
    let theirPort: HTMLInputElement | null = null;
    let portChips: HTMLElement | null = null;
    // The uplinks on offer, best first for the segment picked: what's already on it, then what has
    // a free port. Rebuilt when the segment changes.
    const fillUplinks = (): void => {
      if (!uplinkSelect) return;
      const current = this.fields.uplink ?? "";
      uplinkSelect.empty();
      uplinkSelect.createEl("option", { value: "", text: "— none —" });
      const choices = uplinkChoices(this.net, this.segment, this.types, this.editing?.path ?? null);
      for (const c of choices) uplinkSelect.createEl("option", { value: c.device.title, text: choiceLabel(c) });
      // Kit in the other networks, by path: a VPN peer or the far end of a tunnel or WAN link.
      const elsewhere = this.store
        .sites()
        .filter((s) => s.site.id !== this.net.site.id)
        .flatMap((s) => s.net.devices.filter((d) => hostsOthers(d.type, this.types)).map((d) => ({ s, d, value: d.path.replace(/\.md$/, "") })));
      if (elsewhere.length) {
        const group = uplinkSelect.createEl("optgroup", { attr: { label: "Other networks" } });
        for (const o of elsewhere) {
          const opt = group.createEl("option", { text: `${o.s.site.name} · ${o.d.title}` });
          opt.value = o.value;
        }
      }
      const known = choices.some((c) => c.device.title === current) || elsewhere.some((o) => o.value === current);
      if (current && !known) {
        const opt = uplinkSelect.createEl("option", { text: `${current.split("/").pop() ?? current} (not a known host)` });
        opt.value = current;
      }
      uplinkSelect.value = current;
    };
    // Its free ports as chips: one tap fills "their port".
    const drawPortChips = (): void => {
      if (!portChips) return;
      portChips.empty();
      const found = this.uplinkHost();
      if (!found) return;
      const { host, net } = found;
      const free = freePorts(net, host);
      if (!free.length) {
        portChips.createSpan({ cls: "brewin-lan-muted", text: host.ports === null ? `${host.title}'s port count isn't recorded.` : `No free ports on ${host.title}.` });
        return;
      }
      portChips.createSpan({ cls: "brewin-lan-muted", text: "Free: " });
      for (const p of free.slice(0, 48)) {
        const chip = portChips.createEl("button", { cls: "brewin-lan-chip brewin-lan-portpick" + (this.fields.uplinkPort === p ? " is-cta" : ""), text: String(p) });
        chip.setAttr("aria-label", `Port ${p} on ${host.title}`);
        chip.addEventListener("click", () => {
          this.fields.uplinkPort = p;
          if (theirPort) theirPort.value = String(p);
          drawPortChips();
        });
      }
    };
    const describePorts = (): void => {
      const uplink = this.fields.uplink ? this.uplinkHost()?.host.title ?? this.fields.uplink.split("/").pop() ?? null : null;
      portsRow?.setName(uplink ? `Ports on the link to ${uplink}` : "Ports on the link");
      portsRow?.setDesc(
        uplink
          ? `Which port at ${uplink}'s end, and which port at this device's end. Leave either blank if it is wireless or unknown.`
          : "Pick an uplink first."
      );
      portsRow?.settingEl.toggleClass("brewin-lan-hidden", !uplink);
      portChips?.toggleClass("brewin-lan-hidden", !uplink);
      drawPortChips();
    };

    new Setting(contentEl)
      .setName("Uplink")
      .setDesc("The switch, router or AP it connects to — this is what draws the topology.")
      .addDropdown((d) => {
        uplinkSelect = d.selectEl;
        fillUplinks();
        d.onChange((v) => {
          if (v !== this.fields.uplink) this.fields.uplinkPort = null;
          if (theirPort) theirPort.value = this.fields.uplinkPort === null ? "" : String(this.fields.uplinkPort);
          this.fields.uplink = v || null;
          describePorts();
        });
      });

    portsRow = new Setting(contentEl)
      .addText((t) => {
        theirPort = t.inputEl;
        t.setPlaceholder("their port")
          .setValue(this.fields.uplinkPort === null ? "" : String(this.fields.uplinkPort))
          .onChange((v) => {
            this.fields.uplinkPort = v.trim() === "" ? null : Number(v) || null;
            drawPortChips();
          });
      })
      .addText((t) =>
        t
          .setPlaceholder("our port")
          .setValue(this.fields.localPort === null ? "" : String(this.fields.localPort))
          .onChange((v) => (this.fields.localPort = v.trim() === "" ? null : Number(v) || null))
      );
    portChips = contentEl.createDiv({ cls: "brewin-lan-portpicks" });
    describePorts();

    // The cable itself: its label, and the patch panel it runs through, if any. Only for an edit —
    // a new device's cable gets its label once it's in the wall.
    if (this.editing && (this.net.panels.length || this.run.cable || this.run.patch)) {
      new Setting(contentEl)
        .setName("Cable label")
        .setDesc("What's written on the cable of this link, so the far end can be found.")
        .addText((t) => t.setPlaceholder("C-014").setValue(this.run.cable).onChange((v) => (this.run.cable = v)));
      new Setting(contentEl)
        .setName("Through a patch panel")
        .setDesc("Which panel, and which of its ports.")
        .addDropdown((d) => {
          d.addOption("", "— direct —");
          this.net.panels.forEach((p) => {
            d.addOption(p.title, p.title);
          });
          if (this.run.patch && !this.net.panels.some((p) => p.title === this.run.patch)) d.addOption(this.run.patch, `${this.run.patch} (no note)`);
          d.setValue(this.run.patch ?? "").onChange((v) => (this.run.patch = v || null));
        })
        .addText((t) =>
          t
            .setPlaceholder("port")
            .setValue(this.run.patchPort === null ? "" : String(this.run.patchPort))
            .onChange((v) => (this.run.patchPort = v.trim() === "" ? null : Number(v) || null))
        );
    }

    portsSetting = new Setting(contentEl)
      .setName("Ports on this device")
      .setDesc("How many things can plug into it.")
      .addText((t) =>
        t
          .setPlaceholder("8")
          .setValue(this.fields.ports === null ? "" : String(this.fields.ports))
          .onChange((v) => (this.fields.ports = v.trim() === "" ? null : Number(v) || null))
      );
    syncPorts();

    new Setting(contentEl).setName("Location").addText((t) => t.setValue(this.fields.location).onChange((v) => (this.fields.location = v.trim())));

    // What a customer's inventory needs. All optional; a device without them is simply not described.
    const hardware = contentEl.createEl("details", { cls: "brewin-lan-more" });
    hardware.open = !!(this.fields.make || this.fields.model || this.fields.serial || this.fields.firmware || this.fields.warranty);
    hardware.createEl("summary", { text: "Make, model and warranty" });
    const hw: [keyof Hardware, string, string][] = [
      ["make", "Make", "Zyxel"],
      ["model", "Model", "XGS1250-12"],
      ["serial", "Serial number", ""],
      ["firmware", "Firmware", "V1.00"],
      ["warranty", "Warranty ends", "2028-03-31"],
    ];
    for (const [key, name, example] of hw) {
      new Setting(hardware).setName(name).addText((t) => t.setPlaceholder(example).setValue(this.fields[key] ?? "").onChange((v) => (this.fields[key] = v.trim())));
    }

    const buttons = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttons.createEl("button", { text: this.editing ? "Save" : "Create device", cls: "mod-cta" }).addEventListener("click", () => void this.save());
  }

  private addressText(): string {
    if (!this.fields.ip) return "";
    const parsed = parseAddress(this.fields.ip);
    if (!parsed) return this.fields.ip;
    const prefix = parsed.prefix ?? this.fields.prefix ?? this.segment?.cidr?.prefix ?? null;
    return prefix === null ? parsed.ip : `${parsed.ip}/${prefix}`;
  }

  private async save(): Promise<void> {
    const title = this.fields.title.trim();
    if (!this.editing && !title) {
      new Notice("A device needs a name.");
      return;
    }
    if (this.fields.ip && !parseAddress(this.fields.ip)) {
      new Notice(`"${this.fields.ip}" is not an IPv4 address.`);
      return;
    }
    if (this.fields.mac && !normaliseMac(this.fields.mac)) {
      new Notice(`"${this.fields.mac}" is not a MAC address.`);
      return;
    }

    if (this.editing) {
      const device = this.editing;
      await this.store.setType(device, this.fields.type);
      await this.store.setStatus(device, this.fields.status);
      if (this.fields.ip) await this.store.setAddress(device, this.addressText());
      await this.store.setMac(device, normaliseMac(this.fields.mac) ?? "");
      await this.store.setVlan(device, this.fields.vlan);
      await this.store.setAssignment(device, this.fields.assign);
      await this.store.setUplink(device, this.fields.uplink, this.fields.uplinkPort, this.fields.localPort);
      await this.store.setManaged(device, this.fields.managed);
      await this.store.setLocation(device, this.fields.location);
      await this.store.setHardware(device, {
        make: this.fields.make ?? "", model: this.fields.model ?? "", serial: this.fields.serial ?? "",
        firmware: this.fields.firmware ?? "", warranty: this.fields.warranty ?? "",
      });
      if (this.run.cable !== (device.cable ?? "") || this.run.patch !== device.patch || this.run.patchPort !== device.patchPort) {
        await this.store.setRun(device, this.run);
      }
      new Notice(`${device.title} updated.`);
    } else {
      const parsed = this.fields.ip ? parseAddress(this.fields.ip) : null;
      await this.store.createDevice({
        ...this.fields,
        title,
        ip: parsed?.ip ?? "",
        prefix: parsed?.prefix ?? this.fields.prefix ?? this.segment?.cidr?.prefix ?? null,
        mac: normaliseMac(this.fields.mac) ?? "",
      }, this.net.site);
      new Notice(`Device created: ${title}${this.net.site.main ? "" : ` in ${this.net.site.name}`}`);
    }
    this.onDone();
    this.close();
  }

  /** The device the uplink field names: here by title, or anywhere by path. */
  private uplinkHost(): { host: Device; net: Network } | null {
    const v = this.fields.uplink;
    if (!v) return null;
    if (!v.includes("/")) {
      const host = this.net.devices.find((d) => d.title === v);
      return host ? { host, net: this.net } : null;
    }
    for (const { net } of this.store.sites()) {
      const host = net.devices.find((d) => pathMatches(d.path, v));
      if (host) return { host, net };
    }
    return null;
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
