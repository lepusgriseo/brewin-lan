import { App, Modal, Notice, Setting, setIcon } from "obsidian";
import { formatCidr } from "./ip";
import { LanStore } from "./lanStore";
import { Network } from "./network";
import { BgpConfig, EigrpConfig, l3Ifaces, OspfConfig, prefixOf, Redist, REDISTRIBUTABLE, Routing } from "./routing";
import { ipToInt } from "./ip";
import { Device } from "./types";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const num = (text: string): number | null => (/^\s*\d+\s*$/.test(text) ? Number(text) : null);

const REDIST_LABEL: Record<Redist, string> = { connected: "Connected", static: "Static", ospf: "OSPF", eigrp: "EIGRP", bgp: "BGP" };

/**
 * Static routes and the routing protocols on one router. Only the facts that decide whether a
 * design works are asked for; the Health tab and the routing table in the profile show what they
 * add up to.
 */
export class RoutingModal extends Modal {
  private r: Routing;

  constructor(app: App, private store: LanStore, private net: Network, private device: Device, private onDone: () => void) {
    super(app);
    this.r = clone(device.routing);
  }

  onOpen(): void {
    this.contentEl.addClass("brewin-lan-modal", "brewin-lan-routing-modal");
    this.draw();
  }

  /** The device's own networks, for "add every connected network". */
  private connected(): string[] {
    return [...new Set(l3Ifaces(this.net).filter((l) => l.device.path === this.device.path).map((l) => formatCidr(l.cidr)))];
  }

  private draw(): void {
    const el = this.contentEl;
    const scroll = this.modalEl.scrollTop;
    el.empty();
    el.createEl("h3", { text: `Routing on ${this.device.title}` });
    el.createDiv({ cls: "brewin-lan-modal-blurb", text: "Networks can be written as 10.0.12.0/30, with a wildcard (10.0.12.0 0.0.0.3) or a netmask, or as a VLAN's name." });

    // ── Static routes ──
    new Setting(el).setName("Static routes").setHeading();
    const rows = el.createDiv({ cls: "brewin-lan-rows" });
    this.r.routes.forEach((route, i) => {
      const row = rows.createDiv({ cls: "brewin-lan-row" });
      field(row, "To", route.to, "0.0.0.0/0", (v) => (route.to = v), checkPrefix);
      field(row, "Via", route.via, "next hop", (v) => (route.via = v), checkIp);
      field(row, "Distance", route.distance === null ? "" : String(route.distance), "1", (v) => (route.distance = num(v)), checkNumber, true);
      remove(row, `Remove the route to ${route.to || "this network"}`, () => {
        this.r.routes.splice(i, 1);
        this.draw();
      });
    });
    adder(el, "Add a route", () => {
      this.r.routes.push({ to: this.r.routes.some((x) => x.to === "0.0.0.0/0") ? "" : "0.0.0.0/0", via: "", distance: null, label: null });
      this.draw();
    });

    this.drawOspf(el);
    this.drawEigrp(el);
    this.drawBgp(el);

    const buttons = el.createDiv({ cls: "brewin-lan-modal-buttons" });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttons.createEl("button", { text: "Save", cls: "mod-cta" }).addEventListener("click", () => void this.save());
    this.modalEl.scrollTop = scroll;
  }

  private protocolToggle(el: HTMLElement, name: string, desc: string, on: boolean, toggle: (on: boolean) => void): void {
    new Setting(el)
      .setName(name)
      .setDesc(desc)
      .setHeading()
      .addToggle((t) =>
        t.setValue(on).onChange((v) => {
          toggle(v);
          this.draw();
        })
      );
  }

  private drawOspf(el: HTMLElement): void {
    this.protocolToggle(el, "OSPF", "Link state, areas around area 0.", this.r.ospf !== null, (on) => {
      this.r.ospf = on ? { process: 1, routerId: null, networks: [], defaultOriginate: false, redistribute: [] } : null;
    });
    const c = this.r.ospf;
    if (!c) return;
    const box = el.createDiv({ cls: "brewin-lan-protocol" });
    const ids = box.createDiv({ cls: "brewin-lan-row" });
    field(ids, "Process", c.process === null ? "" : String(c.process), "1", (v) => (c.process = num(v)), checkNumber, true);
    field(ids, "Router ID", c.routerId ?? "", "1.1.1.1", (v) => (c.routerId = v.trim() || null), checkIp);
    box.createDiv({ cls: "brewin-lan-k", text: "Networks" });
    c.networks.forEach((n, i) => {
      const row = box.createDiv({ cls: "brewin-lan-row is-wrap" });
      field(row, "Network", n.network, "10.0.0.0/24 or a VLAN", (v) => (n.network = v), checkStatement, false, "is-wide");
      field(row, "Area", n.area === null ? "" : String(n.area), "0", (v) => (n.area = num(v)), checkNumber, true);
      chip(row, "Passive", n.passive, "No hellos on this network: it's advertised, but no neighbour forms here", (on) => (n.passive = on));
      field(row, "Hello", n.hello === null ? "" : String(n.hello), "10", (v) => (n.hello = num(v)), checkNumber, true);
      field(row, "Dead", n.dead === null ? "" : String(n.dead), "40", (v) => (n.dead = num(v)), checkNumber, true);
      select(row, "Type", [["", "Broadcast (default)"], ["point-to-point", "Point-to-point"]], n.type ?? "", (v) => (n.type = v === "point-to-point" ? "point-to-point" : v === "broadcast" ? "broadcast" : null));
      remove(row, `Remove ${n.network || "this network"}`, () => {
        c.networks.splice(i, 1);
        this.draw();
      });
    });
    const adds = box.createDiv({ cls: "brewin-lan-adders" });
    adder(adds, "Add a network", () => {
      c.networks.push({ network: "", area: 0, passive: false, hello: null, dead: null, type: null });
      this.draw();
    });
    adder(adds, "Add every connected network", () => {
      for (const n of this.connected()) if (!c.networks.some((x) => x.network === n)) c.networks.push({ network: n, area: 0, passive: false, hello: null, dead: null, type: null });
      this.draw();
    });
    new Setting(box)
      .setName("Originate a default route")
      .setDesc("default-information originate: tells the others about this router's own default route.")
      .addToggle((t) => t.setValue(c.defaultOriginate).onChange((v) => (c.defaultOriginate = v)));
    redistribute(box, "ospf", c);
  }

  private drawEigrp(el: HTMLElement): void {
    this.protocolToggle(el, "EIGRP", "Cisco's distance vector; neighbours need the same AS number.", this.r.eigrp !== null, (on) => {
      this.r.eigrp = on ? { as: null, routerId: null, networks: [], redistribute: [] } : null;
    });
    const c = this.r.eigrp;
    if (!c) return;
    const box = el.createDiv({ cls: "brewin-lan-protocol" });
    const ids = box.createDiv({ cls: "brewin-lan-row" });
    field(ids, "AS", c.as === null ? "" : String(c.as), "100", (v) => (c.as = num(v)), checkNumber, true);
    field(ids, "Router ID", c.routerId ?? "", "1.1.1.1", (v) => (c.routerId = v.trim() || null), checkIp);
    box.createDiv({ cls: "brewin-lan-k", text: "Networks" });
    c.networks.forEach((n, i) => {
      const row = box.createDiv({ cls: "brewin-lan-row" });
      field(row, "Network", n.network, "10.0.0.0/8 or a VLAN", (v) => (n.network = v), checkStatement, false, "is-wide");
      chip(row, "Passive", n.passive, "No hellos on this network", (on) => (n.passive = on));
      remove(row, `Remove ${n.network || "this network"}`, () => {
        c.networks.splice(i, 1);
        this.draw();
      });
    });
    const adds = box.createDiv({ cls: "brewin-lan-adders" });
    adder(adds, "Add a network", () => {
      c.networks.push({ network: "", passive: false });
      this.draw();
    });
    adder(adds, "Add every connected network", () => {
      for (const n of this.connected()) if (!c.networks.some((x) => x.network === n)) c.networks.push({ network: n, passive: false });
      this.draw();
    });
    redistribute(box, "eigrp", c);
  }

  private drawBgp(el: HTMLElement): void {
    this.protocolToggle(el, "BGP", "Between autonomous systems, such as to an ISP.", this.r.bgp !== null, (on) => {
      this.r.bgp = on ? { as: null, routerId: null, networks: [], neighbours: [], defaultOriginate: false, redistribute: [] } : null;
    });
    const c = this.r.bgp;
    if (!c) return;
    const box = el.createDiv({ cls: "brewin-lan-protocol" });
    const ids = box.createDiv({ cls: "brewin-lan-row" });
    field(ids, "Local AS", c.as === null ? "" : String(c.as), "65001", (v) => (c.as = num(v)), checkNumber, true);
    field(ids, "Router ID", c.routerId ?? "", "1.1.1.1", (v) => (c.routerId = v.trim() || null), checkIp);
    box.createDiv({ cls: "brewin-lan-k", text: "Neighbours" });
    c.neighbours.forEach((n, i) => {
      const row = box.createDiv({ cls: "brewin-lan-row is-wrap" });
      field(row, "Address", n.ip, "192.0.2.1", (v) => (n.ip = v.trim()), checkIp);
      field(row, "Remote AS", n.remoteAs === null ? "" : String(n.remoteAs), "64500", (v) => (n.remoteAs = num(v)), checkNumber, true);
      field(row, "Description", n.description ?? "", "ISP", (v) => (n.description = v.trim() || null), null, false, "is-wide");
      chip(row, "Multihop", n.multihop, "ebgp-multihop: the neighbour isn't on a connected network", (on) => (n.multihop = on));
      remove(row, `Remove neighbour ${n.ip || ""}`, () => {
        c.neighbours.splice(i, 1);
        this.draw();
      });
    });
    adder(box, "Add a neighbour", () => {
      c.neighbours.push({ ip: "", remoteAs: null, description: null, multihop: false });
      this.draw();
    });
    box.createDiv({ cls: "brewin-lan-k", text: "Networks it advertises" });
    c.networks.forEach((n, i) => {
      const row = box.createDiv({ cls: "brewin-lan-row" });
      field(row, "Network", n, "10.1.0.0/16", (v) => (c.networks[i] = v), checkPrefix, false, "is-wide");
      remove(row, `Remove ${n || "this network"}`, () => {
        c.networks.splice(i, 1);
        this.draw();
      });
    });
    adder(box, "Add a network", () => {
      c.networks.push("");
      this.draw();
    });
    new Setting(box)
      .setName("Send neighbours a default route")
      .setDesc("neighbor … default-originate.")
      .addToggle((t) => t.setValue(c.defaultOriginate).onChange((v) => (c.defaultOriginate = v)));
    redistribute(box, "bgp", c);
  }

  private async save(): Promise<void> {
    const r = this.r;
    r.routes = r.routes.filter((x) => x.to.trim() && x.via.trim());
    if (r.ospf) r.ospf.networks = r.ospf.networks.filter((n) => n.network.trim());
    if (r.eigrp) r.eigrp.networks = r.eigrp.networks.filter((n) => n.network.trim());
    if (r.bgp) {
      r.bgp.networks = r.bgp.networks.filter((n) => n.trim());
      r.bgp.neighbours = r.bgp.neighbours.filter((n) => n.ip.trim());
    }
    await this.store.setRouting(this.device, r);
    new Notice(`${this.device.title}: routing saved. The Health tab says what it adds up to.`);
    this.onDone();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// ── Small form pieces, shared with the gateway-redundancy window ──────────────────────────────────

type Check = ((text: string) => boolean) | null;
export const checkIp: Check = (t) => !t.trim() || ipToInt(t.trim()) !== null;
export const checkPrefix: Check = (t) => !t.trim() || prefixOf(t) !== null;
export const checkNumber: Check = (t) => !t.trim() || num(t) !== null;
const checkStatement: Check = () => true;

/** A labelled text box. Marked invalid as it's typed in, never blocked. */
export function field(parent: HTMLElement, label: string, value: string, placeholder: string, onInput: (v: string) => void, check: Check, numeric = false, extra = ""): HTMLInputElement {
  const wrap = parent.createEl("label", { cls: `brewin-lan-field ${numeric ? "is-narrow" : ""} ${extra}`.trim() });
  wrap.createSpan({ cls: "brewin-lan-field-label", text: label });
  const input = wrap.createEl("input", { cls: "brewin-lan-input brewin-lan-field-input", type: "text", value });
  input.placeholder = placeholder;
  if (numeric) input.setAttr("inputmode", "numeric");
  const mark = () => input.toggleClass("is-invalid", !!check && !check(input.value));
  mark();
  input.addEventListener("input", () => {
    onInput(input.value);
    mark();
  });
  return input;
}

export function select(parent: HTMLElement, label: string, options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const wrap = parent.createEl("label", { cls: "brewin-lan-field" });
  wrap.createSpan({ cls: "brewin-lan-field-label", text: label });
  const s = wrap.createEl("select", { cls: "dropdown brewin-lan-select" });
  for (const [v, t] of options) s.createEl("option", { value: v, text: t });
  s.value = value;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

export function chip(parent: HTMLElement, text: string, on: boolean, hint: string, onToggle: (on: boolean) => void): HTMLButtonElement {
  const b = parent.createEl("button", { cls: "brewin-lan-chip brewin-lan-feature" + (on ? " is-on" : ""), text });
  b.setAttr("aria-pressed", String(on));
  b.setAttr("title", hint);
  b.addEventListener("click", (e) => {
    e.preventDefault();
    const now = !b.hasClass("is-on");
    b.toggleClass("is-on", now);
    b.setAttr("aria-pressed", String(now));
    onToggle(now);
  });
  return b;
}

export function remove(parent: HTMLElement, label: string, onClick: () => void): void {
  const b = parent.createEl("button", { cls: "clickable-icon brewin-lan-row-remove" });
  setIcon(b, "x");
  b.setAttr("aria-label", label);
  b.addEventListener("click", (e) => {
    e.preventDefault();
    onClick();
  });
}

export function adder(parent: HTMLElement, text: string, onClick: () => void): void {
  const b = parent.createEl("button", { cls: "brewin-lan-chip brewin-lan-adder", text: `＋ ${text}` });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    onClick();
  });
}

function redistribute(box: HTMLElement, self: Redist, cfg: OspfConfig | EigrpConfig | BgpConfig): void {
  box.createDiv({ cls: "brewin-lan-k", text: "Redistribute into it" });
  const chips = box.createDiv({ cls: "brewin-lan-features" });
  for (const r of REDISTRIBUTABLE) {
    if (r === self) continue;
    chip(chips, REDIST_LABEL[r], cfg.redistribute.includes(r), `Pass ${REDIST_LABEL[r]} routes on through ${REDIST_LABEL[self]}`, (on) => {
      cfg.redistribute = on ? [...cfg.redistribute, r] : cfg.redistribute.filter((x) => x !== r);
    });
  }
}
