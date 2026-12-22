// Pure data model — no Obsidian imports, so everything here stays unit-testable.
//
// The vault is the source of truth: a device is a note, a segment (VLAN or plain subnet) is a
// note, and this file describes what the parser makes of their frontmatter. Nothing in the plugin
// keeps its own copy of the network.

/** How an address was come by, which decides whether it belongs in a DHCP pool or outside one. */
import type { ChangeEntry } from "./changelog";
import type { PortChannel, Stp } from "./switching";
import type { Routing } from "./routing";
import type { FhrpEntry } from "./fhrp";

export type Assignment = "static" | "dhcp" | "reserved" | "unknown";

export type DeviceStatus = "active" | "planned" | "offline" | "retired";

/** One address on one interface. A device may have several — HomePi has wlan0, eth0 and wg0. */
export interface Iface {
  /** `wlan0`, `eth0`, `wg0`, or `primary` when the note only said `ip:`. */
  name: string;
  /** Dotted quad, or null for an interface that exists but has no address recorded. */
  ip: string | null;
  /** Prefix length, when the note gave one. */
  prefix: number | null;
  /** An explicit VLAN tag on this interface, overriding whatever the address implies. */
  vlan: number | null;
  mac: string | null;
  assign: Assignment;
  /** Whatever prose came with a legacy `IP:` entry, kept so nothing is silently dropped. */
  note: string;
}

/**
 * The **hardware** of a range of ports: what they are made of and how fast they can go. Written in
 * ranges because that is how a switch is specified — "1–8 are gigabit RJ45, 12 is a 10G SFP+".
 */
export interface PortGroup {
  /** Expanded from `1-8` / `1,3,5` at parse time. */
  ports: number[];
  medium: "copper" | "fibre" | null;
  /** `rj45`, `sfp+`, `lc`… A cage is a socket, not a medium, so both are kept. */
  connector: string | null;
  /** Capable speeds in Mbit/s, ascending. */
  speeds: number[];
  /** The 802.3 physical layer it runs (`10GBASE-SR`, `1000BASE-T`), when said. */
  standard: string | null;
  poe: boolean | null;
  label: string | null;
}

/**
 * A port as the switch note **configures** it, plus any hardware fact true of this one port alone.
 *
 * Occupancy is never stored here — it is derived from which devices say they uplink to this port,
 * so there is only ever one place to edit.
 */
export interface PortConfig {
  port: number;
  mode: "access" | "trunk";
  /** Access VLAN, or a trunk's native VLAN. */
  vlan: number | null;
  /** Trunk only. Empty means "all". */
  allowed: number[];
  label: string | null;
  /** Overrides for this one port, when it differs from its group. */
  medium: "copper" | "fibre" | null;
  connector: string | null;
  speeds: number[];
  standard: string | null;
  /** Protocols and guards on this port, by id (`portfast`, `bpdu-guard`, `lldp`…). */
  features: string[];
  voiceVlan: number | null;
  /** Administratively down. */
  shutdown: boolean;
}

/**
 * What a device draws, and what it can supply.
 *
 * Deliberately all-nullable: every figure here is either measured, printed on a datasheet, or
 * absent, and the third case is the common one. Nothing is defaulted from the device type, because
 * an invented wattage would flow straight into a yearly running cost and be read as a fact.
 */
export interface DevicePower {
  /** Mains draw in watts, *excluding* any PoE this device hands out. */
  watts: number | null;
  /** Peak mains draw, when the datasheet gives one. */
  wattsMax: number | null;
  /** A figure arrived at by analogy or guesswork. Used when nothing better exists, and labelled. */
  wattsEstimated: number | null;
  /** Most recent meter reading, which beats the datasheet. */
  measuredWatts: number | null;
  measuredOn: string | null;
  /** Stated outright; also inferred from a class or a PoE draw being recorded. */
  poePowered: boolean;
  /** 802.3 class 0–8. Gives a conservative PSE-side figure with nothing to measure. */
  poeClass: number | null;
  /** Known PSE-side draw, which beats the class maximum. */
  poeWatts: number | null;
  /** PSE side: total watts this device can hand out across all its ports. */
  poeBudget: number | null;
  /** PSE side: ceiling for any one port. */
  poeMaxPerPort: number | null;
  /** Free text as written — "802.3bt Type 3", "PoE++". Displayed, never parsed for maths. */
  poeStandard: string | null;
}

export interface Device {
  path: string;
  /** Note basename. */
  title: string;
  /** DNS/DHCP name — `hostname:` if given, else the title folded to a legal label. */
  hostname: string;
  /** Device-type id, e.g. `router`, `switch`, `server`. Unknown ids fall back to `other`. */
  type: string;
  status: DeviceStatus;
  location: string | null;
  /** What it is and where it stands, for an inventory: all optional, all as written. */
  make: string | null;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  /** Warranty end, as written (a date, or "lifetime"). */
  warranty: string | null;
  /** Note properties whose names look like credentials. Never printed; the Health tab asks for them to be moved. */
  secretKeys: string[];
  ifaces: Iface[];
  /** Raw link text of the device this one plugs into — resolved against titles later. */
  uplink: string | null;
  /** The link's folder path when it was written with one (`[[Lab/Devices/Router]]` → `Lab/Devices/Router`),
   *  else null. A path says exactly which note is meant, so it decides between two networks' Routers. */
  uplinkPath: string | null;
  /**
   * The **far** end of that link: which port on the uplink device.
   *
   * Two ports are recorded because a link has two ends, and a switch-to-switch link needs both to
   * be traceable — knowing a cable lands on SW1's port 24 does not tell you which of SW2's own
   * ports it left from, and that port is occupied on SW2 either way.
   */
  uplinkPort: number | null;
  /** The **near** end: which port on *this* device the link uses. */
  localPort: number | null;
  /** The label on the cable of that link (`C-014`), as written on the cable itself. */
  cable: string | null;
  /** The patch panel the link runs through, by name, and which of its ports. */
  patch: string | null;
  patchPort: number | null;
  /**
   * Managed, unmanaged, or not recorded. Null is deliberately distinct from `false`: "nobody has
   * said" must not be read as "it cannot do VLANs", or the health check invents faults.
   */
  managed: boolean | null;
  /** Port count, for anything other devices can plug into. */
  ports: number | null;
  poePorts: number[];
  power: DevicePower;
  portGroups: PortGroup[];
  portConfig: PortConfig[];
  /** Bundles of its ports (`port_channels:`). */
  portChannels: PortChannel[];
  stp: Stp;
  /** Static routes and routing protocols (`routes:`, `ospf:`, `eigrp:`, `bgp:`). */
  routing: Routing;
  /** HSRP/VRRP/GLBP groups this device is a member of (`fhrp:`). */
  fhrp: FhrpEntry[];
  /** Link text of services running on it, for the profile panel. */
  services: string[];
  /** IPv6 addresses are recorded and displayed but deliberately not used for maths. */
  ipv6: string[];
  notes: string | null;
  /** What the plugin changed, and when, oldest first (`changes:`). */
  changes: ChangeEntry[];
  mtime: number;
}

export interface IpRange {
  /** Inclusive, as unsigned 32-bit integers. */
  start: number;
  end: number;
}

export interface Cidr {
  /** Network address as an unsigned 32-bit integer. */
  network: number;
  prefix: number;
}

/**
 * A broadcast domain: a tagged VLAN, or — the state of most home networks, including this one —
 * an untagged subnet with no VLAN id at all. Keeping `vlanId` optional is what lets the plugin
 * describe the network as it is today and the segmentation being planned in the same model.
 */
export interface Segment {
  /** Null for a segment synthesised from settings rather than read from a note. */
  path: string | null;
  title: string;
  vlanId: number | null;
  cidr: Cidr | null;
  /** As written, for display and for error messages. */
  cidrText: string;
  gateway: string | null;
  /** DHCP pool, when the segment note declares one. */
  pool: IpRange | null;
  poolText: string;
  /** Ranges held back from automatic assignment (infrastructure, printers, …). */
  reserved: IpRange[];
  /** CSS colour or a palette slot name from the note; null means "take the next palette slot". */
  colour: string | null;
  purpose: string | null;
  /** What this segment may start a connection to: other segments by name, or `internet`. */
  allow: string[];
  /** What it may not. A target in neither list hasn't been decided yet. */
  deny: string[];
}

export type Severity = "error" | "warn" | "info";

export interface Issue {
  code: string;
  severity: Severity;
  message: string;
  /** The note to open to fix it, when there is one. */
  path: string | null;
  /** A second note involved, for conflicts. */
  otherPath?: string | null;
  /** The change that would settle it, when there's one obvious change to make. */
  fix?: Fix;
}

/**
 * One change that settles an issue, as data: the Health tab shows `label` on a button and the store
 * makes the change. Only offered where the right change isn't a judgement call.
 */
export type Fix =
  | { kind: "address"; path: string; cidr: string; label: string }
  | { kind: "assign"; path: string; assign: "static" | "reserved"; label: string }
  | { kind: "clear-local-port"; path: string; label: string }
  | { kind: "drop-rule"; path: string; name: string; label: string }
  | { kind: "new-device"; title: string; type: string; ip: string; prefix: number | null; label: string };
