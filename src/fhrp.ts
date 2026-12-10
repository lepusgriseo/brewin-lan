// First-hop redundancy: HSRP, VRRP and GLBP. Two or more routers share one virtual gateway
// address on a subnet, so the hosts there keep a gateway when one router fails. Pure.
//
// Each router's note lists the groups it's in (`fhrp:`); the plugin gathers the members of each
// group from those notes, says which would be active, and checks what has to agree between them.

import { inSubnet, intToIp, ipToInt } from "./ip";
import { inPool, Network, segmentLabel } from "./network";
import { L3If, l3Ifaces } from "./routing";
import type { Device, Issue, Segment } from "./types";

export type FhrpProtocol = "hsrp" | "vrrp" | "glbp";
export const FHRP_PROTOCOLS: FhrpProtocol[] = ["hsrp", "vrrp", "glbp"];
export const FHRP_LABEL: Record<FhrpProtocol, string> = { hsrp: "HSRP (Cisco)", vrrp: "VRRP (open standard)", glbp: "GLBP (Cisco, load-balancing)" };
export const FHRP_SHORT: Record<FhrpProtocol, string> = { hsrp: "HSRP", vrrp: "VRRP", glbp: "GLBP" };

/** What each protocol does when nothing is said. VRRP preempts by default; the Cisco two don't. */
export const FHRP_DEFAULTS: Record<FhrpProtocol, { priority: number; preempt: boolean }> = {
  hsrp: { priority: 100, preempt: false },
  vrrp: { priority: 100, preempt: true },
  glbp: { priority: 100, preempt: false },
};

/** Group numbers each protocol accepts. */
export function groupRange(p: FhrpProtocol, version: number | null): [number, number] {
  if (p === "hsrp") return version === 2 ? [0, 4095] : [0, 255];
  if (p === "vrrp") return [1, 255];
  return [0, 1023];
}

export interface FhrpEntry {
  protocol: FhrpProtocol | null;
  group: number | null;
  /** The virtual gateway address. */
  vip: string | null;
  priority: number | null;
  preempt: boolean | null;
  /** HSRP version 1 or 2, which don't talk to each other. */
  version: number | null;
  label: string | null;
}

export function fhrpProtocolFrom(text: string | null): FhrpProtocol | null {
  const t = (text ?? "").toLowerCase();
  if (/hsrp|standby/.test(t)) return "hsrp";
  if (/vrrp/.test(t)) return "vrrp";
  if (/glbp/.test(t)) return "glbp";
  return null;
}

export function describeEntry(e: FhrpEntry): string {
  return [e.protocol ? FHRP_SHORT[e.protocol] : "Gateway group", e.group !== null ? String(e.group) : null, e.vip].filter(Boolean).join(" · ");
}

export function fhrpToFrontmatter(entries: FhrpEntry[]): Record<string, unknown>[] {
  return entries.map((e) => {
    const out: Record<string, unknown> = {};
    if (e.protocol) out.protocol = e.protocol;
    if (e.group !== null) out.group = e.group;
    if (e.vip) out.vip = e.vip;
    if (e.priority !== null) out.priority = e.priority;
    if (e.preempt !== null) out.preempt = e.preempt;
    if (e.protocol === "hsrp" && e.version !== null) out.version = e.version;
    if (e.label) out.label = e.label;
    return out;
  });
}

export interface FhrpMember {
  device: Device;
  entry: FhrpEntry;
  /** The device's own address on the virtual gateway's subnet. */
  iface: L3If | null;
  priority: number;
  preempt: boolean;
  /** VRRP: the router whose own address is the virtual one. */
  owner: boolean;
}

export interface FhrpGroup {
  protocol: FhrpProtocol | null;
  group: number | null;
  vip: string | null;
  /** The subnet it's on, from the members' interfaces. */
  key: string;
  label: string;
  segment: Segment | null;
  members: FhrpMember[];
  /** Highest priority, then highest address. GLBP calls it the AVG; the others forward through it. */
  active: FhrpMember | null;
  standby: FhrpMember | null;
}

/** Highest priority wins, then the highest address, as all three protocols elect. */
export function elect(members: FhrpMember[]): FhrpMember[] {
  return [...members].sort((a, b) => b.priority - a.priority || (b.iface?.ip ?? 0) - (a.iface?.ip ?? 0));
}

/** Every group, gathered from its members' notes. */
export function fhrpGroups(net: Network, devices: Device[] = net.devices.filter((d) => d.status !== "retired")): FhrpGroup[] {
  const ifs = l3Ifaces(net, devices);
  const groups = new Map<string, FhrpGroup>();
  for (const d of devices) {
    for (const e of d.fhrp) {
      const vip = e.vip ? ipToInt(e.vip) : null;
      const iface = vip === null ? null : ifs.find((l) => l.device.path === d.path && inSubnet(vip, l.cidr)) ?? null;
      const p = e.protocol ?? "hsrp";
      const owner = p === "vrrp" && iface !== null && iface.ip === vip;
      const member: FhrpMember = { device: d, entry: e, iface, priority: owner ? 255 : e.priority ?? FHRP_DEFAULTS[p].priority, preempt: e.preempt ?? FHRP_DEFAULTS[p].preempt, owner };
      // Members meet on a subnet and a group number; the protocol and address are what has to agree.
      const where = iface ? iface.key : `vip:${e.vip ?? "?"}`;
      const k = `${where}#${e.group ?? "?"}`;
      const g = groups.get(k) ?? { protocol: e.protocol, group: e.group, vip: e.vip, key: where, label: iface?.label ?? e.vip ?? "?", segment: iface?.segment ?? null, members: [], active: null, standby: null };
      g.members.push(member);
      groups.set(k, g);
    }
  }
  for (const g of groups.values()) {
    const order = elect(g.members);
    g.active = order[0] ?? null;
    g.standby = order[1] ?? null;
  }
  return [...groups.values()];
}

/** The group a member is in, and its part in it. */
export function roleOf(groups: FhrpGroup[], device: Device, entry: FhrpEntry): { group: FhrpGroup; role: "active" | "standby" | "listen" } | null {
  for (const g of groups) {
    const m = g.members.find((x) => x.device.path === device.path && x.entry === entry);
    if (!m) continue;
    return { group: g, role: g.active === m ? "active" : g.standby === m ? "standby" : "listen" };
  }
  return null;
}

export function roleLabel(p: FhrpProtocol | null, role: "active" | "standby" | "listen"): string {
  if (p === "vrrp") return role === "active" ? "master" : "backup";
  if (p === "glbp") return role === "active" ? "AVG" : "AVF";
  return role;
}

/** Every virtual gateway address, so the address map and the gateway check know them. */
export function virtualAddresses(groups: FhrpGroup[]): Set<string> {
  return new Set(groups.map((g) => g.vip).filter((v): v is string => !!v));
}

export function fhrpIssues(net: Network, groups: FhrpGroup[], devices: Device[]): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, message: string, path: string | null, otherPath?: string | null) => issues.push({ code, severity, message, path, otherPath });
  const ifs = l3Ifaces(net, devices);

  for (const g of groups) {
    const first = g.members[0];
    const name = `${g.protocol ? FHRP_SHORT[g.protocol] : "Gateway"} group ${g.group ?? "?"} on ${g.label}`;
    for (const m of g.members) {
      const e = m.entry;
      if (!e.vip || ipToInt(e.vip) === null) {
        add("warn", "fhrp-no-vip", `${m.device.title}'s ${describeEntry(e)} has no usable virtual address.`, m.device.path);
        continue;
      }
      if (!m.iface) add("error", "fhrp-no-interface", `${m.device.title} is in ${name} for ${e.vip}, but has no address of its own on that subnet, so it can't take part.`, m.device.path);
      const p = e.protocol ?? "hsrp";
      const [lo, hi] = groupRange(p, e.version);
      if (e.group !== null && (e.group < lo || e.group > hi)) {
        add("warn", "fhrp-group-range", `${m.device.title}: ${FHRP_SHORT[p]}${p === "hsrp" ? ` version ${e.version ?? 1}` : ""} groups run ${lo}–${hi}, so group ${e.group} won't be accepted.`, m.device.path);
      }
      if (e.priority !== null && (e.priority < 1 || e.priority > (p === "vrrp" ? 254 : 255))) {
        add("warn", "fhrp-priority-range", `${m.device.title}: a ${FHRP_SHORT[p]} priority runs 1–${p === "vrrp" ? 254 : 255}${p === "vrrp" ? " (255 is kept for the router that owns the address)" : ""}, so ${e.priority} won't be accepted.`, m.device.path);
      }
    }

    // What every member has to agree on.
    const protocols = new Set(g.members.map((m) => m.entry.protocol ?? "hsrp"));
    if (protocols.size > 1) add("error", "fhrp-protocol-mismatch", `${name} mixes ${[...protocols].map((p) => FHRP_SHORT[p]).join(" and ")}; members only hear their own protocol.`, first.device.path, g.members[1].device.path);
    const vips = new Set(g.members.map((m) => m.entry.vip).filter(Boolean));
    if (vips.size > 1) add("error", "fhrp-vip-mismatch", `${name} has different virtual addresses (${[...vips].join(", ")}); every member has to use the same one.`, first.device.path, g.members[1].device.path);
    const versions = new Set(g.members.filter((m) => (m.entry.protocol ?? "hsrp") === "hsrp").map((m) => m.entry.version ?? 1));
    if (versions.size > 1) add("error", "fhrp-version-mismatch", `${name} mixes HSRP versions 1 and 2, which don't hear each other; each side would make itself active.`, first.device.path, g.members[1].device.path);

    if (g.members.length === 1 && first.iface) {
      add("info", "fhrp-single", `${name} has only ${first.device.title} in it, so nothing takes over if it fails.`, first.device.path);
    } else if (g.members.length > 1 && g.active && g.standby && g.active.priority === g.standby.priority) {
      add("info", "fhrp-priority-tie", `${name}: ${g.active.device.title} and ${g.standby.device.title} have the same priority (${g.active.priority}), so the higher address decides; ${g.active.device.title} becomes ${roleLabel(g.protocol, "active")}. Set a priority to choose.`, g.active.device.path, g.standby.device.path);
    }
    if (g.members.length > 1 && g.active && !g.active.preempt && g.protocol !== "vrrp") {
      add("info", "fhrp-no-preempt", `${name}: ${g.active.device.title} has the highest priority but no preempt, so after it recovers from a failure it stays standby.`, g.active.device.path);
    }

    // The point of the group: hosts have to be using the virtual address.
    const seg = g.segment;
    if (seg && g.vip && vips.size === 1) {
      if (seg.gateway && seg.gateway !== g.vip) {
        add("warn", "fhrp-gateway-not-vip", `${segmentLabel(seg)} gives its hosts ${seg.gateway} as gateway, not ${g.vip}, the virtual address of ${name}, so the redundancy does nothing for them.`, seg.path, first.device.path);
      } else if (!seg.gateway) {
        add("info", "fhrp-gateway-unset", `${segmentLabel(seg)} has no gateway recorded; with ${name}, it should be ${g.vip}.`, seg.path);
      }
      const vipInt = ipToInt(g.vip);
      if (vipInt !== null && inPool(vipInt, seg)) add("warn", "fhrp-vip-in-pool", `${g.vip}, the virtual address of ${name}, is inside the DHCP pool of ${segmentLabel(seg)}.`, seg.path, first.device.path);
    }
    if (g.vip) {
      const vipInt = ipToInt(g.vip);
      const holder = vipInt === null ? null : ifs.find((l) => l.ip === vipInt && !(g.members.some((m) => m.owner && m.device.path === l.device.path)));
      if (holder) {
        add("error", "fhrp-vip-taken", `${g.vip}, the virtual address of ${name}, is also ${holder.device.title}'s own address.${holder.device.fhrp.some((e) => e.vip === g.vip) && (g.protocol ?? "hsrp") !== "vrrp" ? " Only VRRP lets a router's own address be the virtual one." : ""}`, holder.device.path, first.device.path);
      }
    }
  }

  // The same virtual address under two group numbers on one subnet.
  const byVip = new Map<string, FhrpGroup[]>();
  for (const g of groups) if (g.vip) byVip.set(`${g.key}|${g.vip}`, [...(byVip.get(`${g.key}|${g.vip}`) ?? []), g]);
  for (const same of byVip.values()) {
    if (same.length < 2) continue;
    const who = same.map((g) => `${g.members.map((m) => m.device.title).join(", ")} in group ${g.group ?? "?"}`).join("; ");
    add("error", "fhrp-group-mismatch", `${same[0].vip} is the virtual address of more than one group number (${who}); members have to share the group number to hear each other.`, same[0].members[0].device.path, same[1].members[0].device.path);
  }
  return issues;
}

export function vipLabel(vip: string | null): string {
  if (!vip) return "?";
  const n = ipToInt(vip);
  return n === null ? vip : intToIp(n);
}
