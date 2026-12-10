import { App, Modal, Notice, Setting } from "obsidian";
import { FHRP_DEFAULTS, FHRP_LABEL, FhrpEntry, fhrpGroups, FhrpProtocol, groupRange, roleLabel, roleOf } from "./fhrp";
import { LanStore } from "./lanStore";
import { Network, segmentLabel } from "./network";
import { l3Ifaces } from "./routing";
import { adder, checkIp, checkNumber, chip, field, remove, select } from "./routingModal";
import { Device } from "./types";

const num = (text: string): number | null => (/^\s*\d+\s*$/.test(text) ? Number(text) : null);

/**
 * The HSRP, VRRP or GLBP groups a router is in. Each group's other members are on their own
 * notes; the Health tab checks that they all agree.
 */
export class FhrpModal extends Modal {
  private entries: FhrpEntry[];

  constructor(app: App, private store: LanStore, private net: Network, private device: Device, private onDone: () => void) {
    super(app);
    this.entries = device.fhrp.map((e) => ({ ...e }));
  }

  onOpen(): void {
    this.contentEl.addClass("brewin-lan-modal", "brewin-lan-routing-modal");
    this.draw();
  }

  /** A sensible new group: the first of this router's subnets without one, its gateway as the virtual address. */
  private suggestion(): FhrpEntry {
    const mine = l3Ifaces(this.net).filter((l) => l.device.path === this.device.path && l.segment);
    const free = mine.find((l) => !this.entries.some((e) => e.vip && l.segment?.gateway === e.vip)) ?? mine[0];
    const vlan = free?.segment?.vlanId ?? null;
    return { protocol: "hsrp", group: vlan !== null && vlan <= 255 ? vlan : 1, vip: free?.segment?.gateway ?? null, priority: null, preempt: null, version: null, label: null };
  }

  private draw(): void {
    const el = this.contentEl;
    el.empty();
    el.createEl("h3", { text: `Gateway redundancy on ${this.device.title}` });
    el.createDiv({
      cls: "brewin-lan-modal-blurb",
      text: "Routers in a group share one virtual gateway address, so hosts keep a gateway when one fails. Record the group on every member, and give the VLAN that address as its gateway.",
    });
    const groups = fhrpGroups(this.net);
    this.entries.forEach((e, i) => {
      const card = el.createDiv({ cls: "brewin-lan-protocol" });
      const saved = this.device.fhrp[i];
      const role = saved ? roleOf(groups, this.device, saved) : null;
      const head = card.createDiv({ cls: "brewin-lan-protocol-head" });
      head.createSpan({ cls: "brewin-lan-k", text: role ? `${role.group.label} · ${roleLabel(role.group.protocol, role.role)} of ${role.group.members.length}` : "New group" });
      remove(head, "Remove this group", () => {
        this.entries.splice(i, 1);
        this.draw();
      });
      const row = card.createDiv({ cls: "brewin-lan-row is-wrap" });
      select(row, "Protocol", (Object.keys(FHRP_LABEL) as FhrpProtocol[]).map((p) => [p, FHRP_LABEL[p]]), e.protocol ?? "hsrp", (v) => {
        e.protocol = v as FhrpProtocol;
        this.draw();
      });
      const p = e.protocol ?? "hsrp";
      if (p === "hsrp") {
        select(row, "Version", [["", "1 (default)"], ["2", "2"]], e.version === 2 ? "2" : "", (v) => {
          e.version = v === "2" ? 2 : null;
          this.draw();
        });
      }
      const [lo, hi] = groupRange(p, e.version);
      field(row, `Group (${lo}–${hi})`, e.group === null ? "" : String(e.group), String(lo), (v) => (e.group = num(v)), checkNumber, true);
      field(row, "Virtual address", e.vip ?? "", "10.0.10.1", (v) => (e.vip = v.trim() || null), checkIp, false, "is-wide");
      const d = FHRP_DEFAULTS[p];
      field(row, "Priority", e.priority === null ? "" : String(e.priority), String(d.priority), (v) => (e.priority = num(v)), checkNumber, true);
      chip(row, "Preempt", e.preempt ?? d.preempt, `Take back the active role after recovering${e.preempt === null ? ` (${p.toUpperCase()} default: ${d.preempt ? "on" : "off"})` : ""}`, (on) => (e.preempt = on));
      const seg = role?.group.segment;
      if (seg && e.vip && seg.gateway !== e.vip) card.createDiv({ cls: "brewin-lan-muted", text: `${segmentLabel(seg)} gives hosts ${seg.gateway ?? "no gateway"}; it should be ${e.vip}.` });
    });
    adder(el, "Add a group", () => {
      this.entries.push(this.suggestion());
      this.draw();
    });
    new Setting(el).setName("Who becomes active").setDesc("Highest priority wins, then the highest address. Give the router you want active 110 and preempt on.");

    const buttons = el.createDiv({ cls: "brewin-lan-modal-buttons" });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttons.createEl("button", { text: "Save", cls: "mod-cta" }).addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    await this.store.setFhrp(this.device, this.entries.filter((e) => e.vip || e.group !== null));
    new Notice(`${this.device.title}: gateway redundancy saved.`);
    this.onDone();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
