import { Notice } from "obsidian";
import { cidrsOverlap, ipToInt, inSubnet, parseCidr } from "./ip";
import { calculate, formatCount, prefixForHosts, splitSubnet, SubnetInfo, SubnetInput } from "./subnet";
import { ViewContext } from "./viewContext";

export interface CalcState {
  text: string;
  /** The prefix to split into, or null for no split. Cleared when the subnet changes size. */
  split: number | null;
  hosts: string;
}

export const EMPTY_CALC: CalcState = { text: "", split: null, hosts: "" };

/**
 * The subnet calculator: IPv4 and IPv6. Type an address with a prefix or mask and it answers as
 * you type; nothing is written anywhere. The VLANs already in the notes are one tap away, and an
 * IPv4 answer says which of them it falls in.
 */
export function renderCalculator(root: HTMLElement, ctx: ViewContext, state: CalcState): void {
  const wrap = root.createDiv({ cls: "brewin-lan-calc" });

  const input = wrap.createEl("input", {
    cls: "brewin-lan-calc-input brewin-lan-mono",
    type: "text",
    attr: { "data-focus-key": "calc", placeholder: "192.168.1.10/24 or 2001:db8::/48", "aria-label": "Address with a prefix or netmask", spellcheck: "false", autocapitalize: "off", autocomplete: "off" },
  });
  input.value = state.text;

  const known = ctx.net.segments.filter((s) => s.cidr);
  if (known.length) {
    const picks = wrap.createDiv({ cls: "brewin-lan-calc-picks" });
    picks.createSpan({ cls: "brewin-lan-muted", text: "Your subnets" });
    for (const seg of known) {
      const chip = picks.createEl("button", { cls: "brewin-lan-chip brewin-lan-calc-pick", text: seg.title });
      chip.setAttr("aria-label", `Calculate ${seg.title}, ${seg.cidrText}`);
      chip.addEventListener("click", () => {
        input.value = seg.cidrText;
        update();
      });
    }
  }

  const out = wrap.createDiv({ cls: "brewin-lan-calc-out" });
  let lastSize = "";
  const update = (): void => {
    state.text = input.value;
    const r = calculate(state.text);
    const size = r.ok ? `${r.info.version}/${r.info.prefix}` : "";
    if (size !== lastSize) {
      if (lastSize !== "") state.split = null;
      lastSize = size;
    }
    out.empty();
    if (!r.ok) {
      out.createDiv({ cls: "brewin-lan-calc-hint", text: state.text.trim() ? r.error : "Type an address with a prefix (/24) or a netmask (255.255.255.0). IPv6 works the same way: 2001:db8::/48." });
      renderHostsNeeded(out, state, 4);
      return;
    }
    renderAnswer(out, ctx, r.info, r.input);
    renderSplit(out, state, r.input);
    renderHostsNeeded(out, state, r.info.version);
  };
  input.addEventListener("input", update);
  // Restoring the text after a redraw keeps the answer; a redraw shouldn't make you retype.
  update();
}

/** A value you can tap to copy — the reason to look one up is usually to paste it somewhere. */
function copyable(parent: HTMLElement, label: string, value: string, extra?: string): void {
  const row = parent.createDiv({ cls: "brewin-lan-kv brewin-lan-calc-row", attr: { role: "button", tabindex: "0", "aria-label": `Copy ${label}: ${value}` } });
  row.createSpan({ cls: "brewin-lan-k", text: label });
  const v = row.createSpan({ cls: "brewin-lan-mono brewin-lan-calc-v", text: value });
  if (extra) v.createSpan({ cls: "brewin-lan-muted brewin-lan-calc-extra", text: ` ${extra}` });
  const copy = (): void => {
    void navigator.clipboard.writeText(value).then(
      () => new Notice(`Copied ${value}`),
      () => new Notice("Couldn't reach the clipboard.")
    );
  };
  row.addEventListener("click", copy);
  row.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      copy();
    }
  });
}

function renderAnswer(out: HTMLElement, ctx: ViewContext, i: SubnetInfo, input: SubnetInput): void {
  const card = out.createDiv({ cls: "brewin-lan-calc-card" });
  const head = card.createDiv({ cls: "brewin-lan-calc-head" });
  head.createSpan({ cls: "brewin-lan-mono brewin-lan-calc-cidr", text: i.cidr });
  head.createSpan({ cls: "brewin-lan-chip brewin-lan-calc-tag", text: `IPv${i.version}` });
  head.createSpan({ cls: "brewin-lan-chip brewin-lan-calc-tag", text: i.kind });
  if (i.ipClass) head.createSpan({ cls: "brewin-lan-chip brewin-lan-calc-tag", text: `Class ${i.ipClass}` });

  const notes: string[] = [];
  if (input.assumedPrefix) notes.push(`No prefix given, so this is a single host (/${i.prefix}). Add a prefix or a netmask for a subnet.`);
  if (input.fromWildcard) notes.push(`Read ${i.wildcard} as a wildcard mask (the Cisco ACL kind), which is /${i.prefix}.`);
  if (i.isHost && !input.assumedPrefix) notes.push(`${i.address} is a host in this subnet; the subnet starts at ${i.network}.`);
  for (const n of notes) card.createDiv({ cls: "brewin-lan-calc-note", text: n });

  const rows = card.createDiv({ cls: "brewin-lan-calc-rows" });
  if (i.version === 4) {
    copyable(rows, "Network", i.network);
    copyable(rows, "Netmask", i.netmask as string, `/${i.prefix}`);
    copyable(rows, "Wildcard", i.wildcard as string);
    if (i.broadcast) copyable(rows, "Broadcast", i.broadcast);
    if (i.firstHost && i.lastHost) {
      copyable(rows, "First host", i.firstHost);
      copyable(rows, "Last host", i.lastHost);
    }
    copyable(rows, "Usable hosts", formatCount(i.usable), i.prefix === 31 ? "(point-to-point link, RFC 3021)" : `of ${formatCount(i.total)} addresses`);
  } else {
    if (i.isHost) copyable(rows, "Address", i.address);
    copyable(rows, "Expanded", i.expanded as string);
    copyable(rows, "Network", i.network);
    if (i.firstHost && i.lastHost) {
      copyable(rows, "First address", i.firstHost);
      copyable(rows, "Last address", i.lastHost);
    }
    copyable(rows, "Addresses", formatCount(i.total));
    if (i.lans64 !== null) copyable(rows, "/64 networks", formatCount(i.lans64), i.prefix === 64 ? "(this is one LAN)" : undefined);
  }
  copyable(rows, "Reverse zone", i.reverse.zone, i.reverse.exact ? undefined : "(holds more than this subnet)");

  if (i.binary && i.maskBinary) renderBinary(card, i.binary, i.maskBinary, i.prefix);
  if (i.version === 4) renderInYourNetwork(card, ctx, i);
}

/** The address and mask in bits with the prefix marked, which is how the arithmetic is taught. */
function renderBinary(card: HTMLElement, address: string, mask: string, prefix: number): void {
  const box = card.createDiv({ cls: "brewin-lan-calc-binary" });
  box.createDiv({ cls: "brewin-lan-muted brewin-lan-calc-binary-head", text: `In binary: ${prefix} network bits | ${32 - prefix} host bits` });
  for (const [label, bits] of [["Address", address], ["Mask", mask]] as const) {
    const line = box.createDiv({ cls: "brewin-lan-calc-bits" });
    line.createSpan({ cls: "brewin-lan-k", text: label });
    const code = line.createSpan({ cls: "brewin-lan-mono" });
    for (let o = 0; o < 4; o++) {
      if (o > 0) code.appendText(".");
      for (let b = o * 8; b < o * 8 + 8; b++) {
        if (b === prefix && prefix > 0 && prefix < 32) code.createSpan({ cls: "brewin-lan-calc-split", text: "|" });
        code.createSpan({ cls: b < prefix ? "brewin-lan-calc-netbit" : "brewin-lan-calc-hostbit", text: bits[b] });
      }
    }
  }
}

/** Which of the VLANs in the notes this touches — the calculator's link to the rest of the plugin. */
function renderInYourNetwork(card: HTMLElement, ctx: ViewContext, i: SubnetInfo): void {
  const typed = parseCidr(i.cidr);
  const host = ipToInt(i.address);
  if (!typed || host === null) return;
  const lines: { seg: string; how: string }[] = [];
  // Every network: the one being looked at first, the others named.
  const ordered = [...ctx.sites].sort((a, b) => Number(b.site.id === ctx.net.site.id) - Number(a.site.id === ctx.net.site.id));
  for (const { site, net } of ordered) {
    const where = site.id === ctx.net.site.id ? "" : ` (${site.name})`;
    for (const seg of net.segments) {
      if (!seg.cidr) continue;
      const name = seg.title + where;
      if (seg.cidr.network === typed.network && seg.cidr.prefix === typed.prefix) lines.push({ seg: name, how: "is this subnet" });
      else if (i.isHost && inSubnet(host, seg.cidr)) lines.push({ seg: name, how: `holds ${i.address}` });
      else if (cidrsOverlap(seg.cidr, typed)) lines.push({ seg: name, how: `overlaps it (${seg.cidrText})` });
    }
  }
  if (!lines.length) return;
  const box = card.createDiv({ cls: "brewin-lan-calc-mine" });
  for (const l of lines) {
    const row = box.createDiv();
    row.createSpan({ cls: "brewin-lan-calc-seg", text: l.seg });
    row.appendText(` ${l.how}`);
  }
}

function renderSplit(out: HTMLElement, state: CalcState, input: SubnetInput): void {
  const bits = input.address.version === 4 ? 32 : 128;
  const options: number[] = [];
  for (let p = input.prefix + 1; p <= Math.min(bits, input.prefix + 12); p++) options.push(p);
  // The size IPv6 LANs are always cut to, even when it's further away than the list goes.
  if (input.address.version === 6 && input.prefix < 64 && !options.includes(64)) options.push(64);
  if (!options.length) return;

  const box = out.createDiv({ cls: "brewin-lan-calc-card" });
  const bar = box.createDiv({ cls: "brewin-lan-calc-splitbar" });
  bar.createSpan({ text: "Split into" });
  const select = bar.createEl("select", { cls: "dropdown brewin-lan-calc-select", attr: { "aria-label": "Split into subnets of this size" } });
  select.createEl("option", { value: "", text: "choose a size…" });
  for (const p of options) {
    const s = splitSubnet(input, p, 1);
    if (!s) continue;
    const each = input.address.version === 4 ? `${formatCount(s.eachUsable)} host${s.eachUsable === BigInt(1) ? "" : "s"} each` : `${formatCount(s.eachUsable, true)} addresses each`;
    select.createEl("option", { value: String(p), text: `/${p}: ${formatCount(s.count, true)} × ${each}` });
  }
  select.value = state.split === null ? "" : String(state.split);

  const list = box.createDiv();
  const draw = (): void => {
    list.empty();
    if (state.split === null) return;
    const s = splitSubnet(input, state.split, 256);
    if (!s) return;
    if (s.truncated) list.createDiv({ cls: "brewin-lan-calc-note", text: `The first ${s.rows.length} of ${formatCount(s.count)}.` });
    const scroll = list.createDiv({ cls: "brewin-lan-table-scroll" });
    const table = scroll.createEl("table", { cls: "brewin-lan-calc-table" });
    const v4 = input.address.version === 4;
    const head = table.createEl("thead").createEl("tr");
    for (const h of ["Subnet", v4 ? "Hosts" : "Addresses", ...(v4 ? ["Broadcast"] : [])]) head.createEl("th", { text: h });
    const body = table.createEl("tbody");
    for (const row of s.rows) {
      const tr = body.createEl("tr");
      tr.createEl("td", { cls: "brewin-lan-mono", text: row.cidr });
      tr.createEl("td", { cls: "brewin-lan-mono", text: row.first && row.last ? (row.first === row.last ? row.first : `${row.first} – ${row.last}`) : "—" });
      if (v4) tr.createEl("td", { cls: "brewin-lan-mono", text: row.broadcast ?? "—" });
    }
  };
  select.addEventListener("change", () => {
    state.split = select.value === "" ? null : Number(select.value);
    draw();
  });
  draw();
}

/** The reverse question, for planning: how big a subnet does this many hosts need? */
function renderHostsNeeded(out: HTMLElement, state: CalcState, version: 4 | 6): void {
  const box = out.createDiv({ cls: "brewin-lan-calc-card brewin-lan-calc-hosts" });
  const label = box.createEl("label", { cls: "brewin-lan-calc-splitbar" });
  label.createSpan({ text: "Hosts needed" });
  const input = label.createEl("input", { cls: "brewin-lan-calc-num", type: "text", attr: { "data-focus-key": "calc-hosts", inputmode: "numeric", placeholder: "50", "aria-label": "Hosts needed" } });
  input.value = state.hosts;
  const answer = box.createDiv({ cls: "brewin-lan-calc-note" });
  const show = (): void => {
    state.hosts = input.value;
    const n = Number(input.value.replace(/[,\s]/g, ""));
    answer.empty();
    if (!input.value.trim()) return;
    if (!Number.isFinite(n) || n < 1) {
      answer.setText("A whole number of hosts, 1 or more.");
      return;
    }
    const prefix = prefixForHosts(n, version);
    if (prefix === null) {
      answer.setText(`No IPv${version} subnet holds that many.`);
      return;
    }
    const bits = version === 4 ? 32 : 128;
    const total = BigInt(1) << BigInt(bits - prefix);
    const usable = version === 4 ? (prefix <= 30 ? total - BigInt(2) : prefix === 31 ? BigInt(2) : BigInt(1)) : total;
    answer.setText(`IPv${version}: a /${prefix}, with ${formatCount(usable)} usable.`);
    if (version === 6 && prefix > 64) answer.appendText(" A LAN is still a /64, though: SLAAC needs it.");
  };
  input.addEventListener("input", show);
  show();
}
