// Layer 2 beyond VLANs: port channels (LACP, PAgP or static bundles), the protocols and guards
// configured on a port, and spanning tree's bridge priority. Pure — no Obsidian imports.
//
// A channel is written on the device that has it, as its member ports; a bundle between two devices
// is still recorded as one uplink, landing on one member at each end. Both ends being channels is
// what says the link is a bundle, so nothing new is needed on the link itself.

// ── Port channels ──────────────────────────────────────────────────────────────

export type ChannelProtocol = "lacp" | "pagp" | "static";
export type ChannelMode = "active" | "passive" | "desirable" | "auto" | "on";

export interface PortChannel {
  /** Port-channel number: Po1 is 1. */
  id: number;
  ports: number[];
  protocol: ChannelProtocol | null;
  mode: ChannelMode | null;
  label: string | null;
}

export const PROTOCOL_LABEL: Record<ChannelProtocol, string> = { lacp: "LACP (802.3ad)", pagp: "PAgP (Cisco)", static: "Static (no negotiation)" };
export const MODES: Record<ChannelProtocol, ChannelMode[]> = { lacp: ["active", "passive"], pagp: ["desirable", "auto"], static: ["on"] };
export const MODE_LABEL: Record<ChannelMode, string> = {
  active: "Active: starts LACP",
  passive: "Passive: answers LACP",
  desirable: "Desirable: starts PAgP",
  auto: "Auto: answers PAgP",
  on: "On: always bundled",
};

/** `lacp`, `802.3ad`, `LACP (802.3ad)`, `etherchannel on` — and the protocol a mode implies. */
export function protocolFrom(protocol: unknown, mode: ChannelMode | null): ChannelProtocol | null {
  const t = String(protocol ?? "").toLowerCase();
  if (/lacp|802\.3ad|802\.1ax/.test(t)) return "lacp";
  if (/pagp/.test(t)) return "pagp";
  if (/static|^on$|none|manual/.test(t)) return "static";
  if (mode === "active" || mode === "passive") return "lacp";
  if (mode === "desirable" || mode === "auto") return "pagp";
  if (mode === "on") return "static";
  return null;
}

export function modeFrom(value: unknown): ChannelMode | null {
  const t = String(value ?? "").trim().toLowerCase();
  return (["active", "passive", "desirable", "auto", "on"] as ChannelMode[]).find((m) => t === m || t.startsWith(m + " ")) ?? null;
}

/** "Po1 · 9-10 · LACP active". */
export function describeChannel(c: PortChannel, formatPorts: (p: number[]) => string): string {
  const how = [c.protocol ? c.protocol.toUpperCase().replace("STATIC", "static") : null, c.mode].filter(Boolean).join(" ");
  return [`Po${c.id}`, formatPorts(c.ports), how || null, c.label].filter(Boolean).join(" · ");
}

export function channelOf(channels: PortChannel[], port: number | null): PortChannel | null {
  if (port === null) return null;
  return channels.find((c) => c.ports.includes(port)) ?? null;
}

/** What membership the port window asks for: out of every channel, into one, or into a new one. */
export type Membership =
  | { kind: "none" }
  | { kind: "existing"; id: number; protocol: ChannelProtocol | null; mode: ChannelMode | null; label: string | null }
  | { kind: "new"; protocol: ChannelProtocol | null; mode: ChannelMode | null; label: string | null };

/** Puts ports in (or out of) a channel; a port is only ever in one, and empty channels go. */
export function applyMembership(channels: PortChannel[], ports: number[], m: Membership): PortChannel[] {
  const touched = new Set(ports);
  let out = channels.map((c) => ({ ...c, ports: c.ports.filter((p) => !touched.has(p)) }));
  if (m.kind === "existing") {
    const target = out.find((c) => c.id === m.id);
    if (target) Object.assign(target, { ports: [...target.ports, ...ports], protocol: m.protocol, mode: m.mode, label: m.label });
    else out.push({ id: m.id, ports: [...ports], protocol: m.protocol, mode: m.mode, label: m.label });
  } else if (m.kind === "new") {
    const id = Math.max(0, ...channels.map((c) => c.id)) + 1;
    out.push({ id, ports: [...ports], protocol: m.protocol, mode: m.mode, label: m.label });
  }
  out = out.filter((c) => c.ports.length > 0).map((c) => ({ ...c, ports: [...new Set(c.ports)].sort((a, b) => a - b) }));
  return out.sort((a, b) => a.id - b.id);
}

/**
 * Whether the two ends of a bundle will form one, or why not. Unknown (nothing recorded) is fine:
 * only a combination that cannot work is called.
 */
export function bundleVerdict(a: PortChannel, b: PortChannel): string | null {
  if (!a.protocol || !b.protocol) return null;
  if (a.protocol !== b.protocol) {
    if (a.protocol === "static" || b.protocol === "static") return "one end is static (on) and the other negotiates, so the negotiating end never bundles";
    return "one end runs LACP and the other PAgP, which don't talk to each other";
  }
  if (a.mode === "passive" && b.mode === "passive") return "both ends are LACP passive, so neither starts the negotiation";
  if (a.mode === "auto" && b.mode === "auto") return "both ends are PAgP auto, so neither starts the negotiation";
  return null;
}

// ── Protocols and guards on a port ─────────────────────────────────────────────

export interface PortFeature {
  id: string;
  label: string;
  group: "Spanning tree" | "Discovery" | "Security" | "Link" | "QoS";
  hint: string;
}

export const PORT_FEATURES: PortFeature[] = [
  { id: "portfast", label: "PortFast", group: "Spanning tree", hint: "edge port: forwards at once, for end devices" },
  { id: "bpdu-guard", label: "BPDU guard", group: "Spanning tree", hint: "shuts the port if a switch appears on it" },
  { id: "bpdu-filter", label: "BPDU filter", group: "Spanning tree", hint: "sends and takes no BPDUs" },
  { id: "root-guard", label: "Root guard", group: "Spanning tree", hint: "refuses a better root bridge through this port" },
  { id: "loop-guard", label: "Loop guard", group: "Spanning tree", hint: "blocks rather than forwards when BPDUs stop" },
  { id: "lldp", label: "LLDP", group: "Discovery", hint: "IEEE neighbour discovery" },
  { id: "cdp", label: "CDP", group: "Discovery", hint: "Cisco neighbour discovery" },
  { id: "dot1x", label: "802.1X", group: "Security", hint: "port-based authentication" },
  { id: "mab", label: "MAB", group: "Security", hint: "MAC authentication bypass" },
  { id: "port-security", label: "Port security", group: "Security", hint: "limits the MAC addresses allowed" },
  { id: "dhcp-snooping-trust", label: "DHCP snooping trusted", group: "Security", hint: "DHCP server replies allowed in here" },
  { id: "dai-trust", label: "ARP inspection trusted", group: "Security", hint: "ARP not checked on this port" },
  { id: "ip-source-guard", label: "IP source guard", group: "Security", hint: "only addresses DHCP snooping knows" },
  { id: "storm-control", label: "Storm control", group: "Security", hint: "caps broadcast and multicast" },
  { id: "udld", label: "UDLD", group: "Link", hint: "catches one-way fibre links" },
  { id: "eee", label: "Energy-efficient Ethernet", group: "Link", hint: "802.3az low-power idle" },
  { id: "jumbo", label: "Jumbo frames", group: "Link", hint: "MTU above 1500" },
  { id: "flow-control", label: "Flow control", group: "Link", hint: "802.3x pause frames" },
  { id: "qos-trust", label: "QoS trust", group: "QoS", hint: "keeps the markings frames arrive with" },
];

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A feature as written (`BPDU Guard`, `bpduguard`, `802.1x`) → its id; anything unknown is kept as written. */
export function featureId(text: string): string {
  const t = squash(text);
  const hit = PORT_FEATURES.find((f) => squash(f.id) === t || squash(f.label) === t);
  if (hit) return hit.id;
  if (t === "8021x" || t === "dot1x") return "dot1x";
  if (t === "edge" || t === "edgeport" || t === "spanningtreeportfast") return "portfast";
  return text.trim();
}

export function featureLabel(id: string): string {
  return PORT_FEATURES.find((f) => f.id === id)?.label ?? id;
}

// ── Spanning tree ──────────────────────────────────────────────────────────────

export type StpMode = "stp" | "rstp" | "mstp" | "pvst+" | "rapid-pvst+";
export const STP_MODES: StpMode[] = ["rstp", "mstp", "rapid-pvst+", "pvst+", "stp"];
export const STP_LABEL: Record<StpMode, string> = {
  stp: "STP (802.1D)",
  rstp: "RSTP (802.1w)",
  mstp: "MSTP (802.1s)",
  "pvst+": "PVST+ (Cisco)",
  "rapid-pvst+": "Rapid PVST+ (Cisco)",
};
export const DEFAULT_PRIORITY = 32768;

export interface Stp {
  mode: StpMode | null;
  /** Bridge priority, 0–61440 in steps of 4096. */
  priority: number | null;
}

export function stpModeFrom(value: unknown): StpMode | null {
  const t = String(value ?? "").toLowerCase().replace(/\s+/g, "");
  if (!t) return null;
  if (/rapid-?pvst/.test(t)) return "rapid-pvst+";
  if (/pvst/.test(t)) return "pvst+";
  if (/mstp|mst|802\.1s/.test(t)) return "mstp";
  if (/rstp|802\.1w/.test(t)) return "rstp";
  if (/stp|802\.1d/.test(t)) return "stp";
  return null;
}

export const validPriority = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 61440 && n % 4096 === 0;

export interface Bridge {
  path: string;
  title: string;
  priority: number;
  mac: string | null;
  /** Links from the top of the network (the gateway's side): 0 is the top. */
  depth: number;
}

/**
 * Which bridge spanning tree elects as root: the lowest priority, then the lowest MAC. Null when a
 * tie on priority can't be settled because a MAC is missing.
 */
export function electRoot(bridges: Bridge[]): Bridge | null {
  if (bridges.length === 0) return null;
  const low = Math.min(...bridges.map((b) => b.priority));
  const tied = bridges.filter((b) => b.priority === low);
  if (tied.length === 1) return tied[0];
  if (tied.some((b) => !b.mac)) return null;
  return [...tied].sort((a, b) => (a.mac as string).localeCompare(b.mac as string))[0];
}
