// Ties the two note kinds together: which segment each address belongs to, which device an
// `uplink:` points at, and what is still free. Pure — no Obsidian imports.
//
// Every other module works from this, so the rules for "which VLAN is this address on" live in
// exactly one place: an explicit `vlan:` on the interface wins, and otherwise the address is
// matched against the segments' CIDRs, longest prefix first — the same order a routing table uses.

import { compareIps, inAnyRange, inRange, inSubnet, ipToInt, nextFreeIp } from "./ip";
import { Device, Iface, IpRange, Segment } from "./types";

/** One address, once it knows where it lives. */
export interface Placement {
  device: Device;
  iface: Iface;
  /** Null when the address matches no known segment, or there is no address at all. */
  segment: Segment | null;
  ipInt: number | null;
}

/**
 * A network: one folder with its own devices and segments. The vault can hold several (home, a
 * lab, a second house); each is read and checked on its own, and `uplink:` may cross between them.
 * Defined in sites.ts — declared here so a Network can carry its own.
 */
export interface Site {
  /** The network's folder, which is also its id. */
  id: string;
  name: string;
  folder: string;
  devicesFolder: string;
  segmentsFolder: string;
  /** What new notes in this network point `up:` at. */
  hub: string;
  /** The network the settings' folders describe — where notes outside any network folder belong. */
  main: boolean;
}

/** One end of a link between two networks. */
export interface LinkEnd {
  siteId: string;
  siteName: string;
  device: Device;
}

/** A device whose `uplink:` is a device in another network — a VPN peer, a tunnel, a WAN link. */
export interface CrossLink {
  /** The device that names the uplink. */
  from: LinkEnd;
  /** The device it names. */
  to: LinkEnd;
  port: number | null;
  localPort: number | null;
}

/** The network the tests and a single-network vault get when nothing says otherwise. */
export const LONE_SITE: Site = { id: "", name: "Network", folder: "", devicesFolder: "", segmentsFolder: "", hub: "", main: true };

export interface Network {
  site: Site;
  /** Links out of this network: its devices whose uplink is elsewhere. */
  external: CrossLink[];
  /** Links into it: devices elsewhere whose uplink is one of these. */
  incoming: CrossLink[];
  devices: Device[];
  /** Patch panels: passive, so not on the diagram or in the address checks, but cables run through them. */
  panels: Device[];
  segments: Segment[];
  placements: Placement[];
  /** Stable colour slot per segment, in the order segments are given. */
  segmentIndex: Map<string, number>;
  byPath: Map<string, Device>;
}

/** Segments are identified by note path, falling back to title for ones built from settings. */
export function segmentKey(segment: Segment): string {
  return segment.path ?? `title:${segment.title.toLowerCase()}`;
}

export function segmentLabel(segment: Segment): string {
  return segment.vlanId === null ? segment.title : `VLAN ${segment.vlanId} · ${segment.title}`;
}

/** The segment an address sits in: an explicit VLAN tag first, then longest-prefix match. */
export function segmentFor(iface: Iface, segments: Segment[]): Segment | null {
  if (iface.vlan !== null) {
    const tagged = segments.find((s) => s.vlanId === iface.vlan);
    if (tagged) return tagged;
  }
  const ip = iface.ip === null ? null : ipToInt(iface.ip);
  if (ip === null) return null;
  const matches = segments.filter((s) => s.cidr && inSubnet(ip, s.cidr));
  if (matches.length === 0) return null;
  return matches.sort((a, b) => (b.cidr?.prefix ?? 0) - (a.cidr?.prefix ?? 0))[0];
}

export const PATCH_PANEL = "patch-panel";

export function buildNetwork(all: Device[], segments: Segment[], site: Site = LONE_SITE): Network {
  const panels = all.filter((d) => d.type === PATCH_PANEL);
  const devices = all.filter((d) => d.type !== PATCH_PANEL);
  const placements: Placement[] = [];
  for (const device of devices) {
    for (const iface of device.ifaces) {
      placements.push({ device, iface, segment: segmentFor(iface, segments), ipInt: iface.ip === null ? null : ipToInt(iface.ip) });
    }
  }
  const segmentIndex = new Map<string, number>();
  segments.forEach((s, i) => segmentIndex.set(segmentKey(s), i));
  return {
    site,
    external: [],
    incoming: [],
    devices,
    panels,
    segments,
    placements,
    segmentIndex,
    byPath: new Map([...devices, ...panels].map((d) => [d.path, d])),
  };
}

/**
 * Finds the device an `uplink:` names. Notes refer to each other by title, but a hostname or a
 * path is just as likely to be typed, so all three resolve.
 */
export function resolveDevice(name: string | null, devices: Device[]): Device | null {
  if (!name) return null;
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  return (
    devices.find((d) => d.title.toLowerCase() === needle) ??
    devices.find((d) => d.hostname.toLowerCase() === needle) ??
    devices.find((d) => d.path.toLowerCase().endsWith("/" + needle + ".md")) ??
    null
  );
}

/** Does a note path answer to a link written with a folder path (`Lab/Devices/Router`)? */
export function pathMatches(notePath: string, linkPath: string): boolean {
  const p = notePath.toLowerCase().replace(/\.md$/, "");
  const l = linkPath.toLowerCase().replace(/^\/+/, "");
  return p === l || p.endsWith("/" + l);
}

/**
 * The device a device's uplink names, among these. A link written with a path means exactly that
 * note, so it never falls back to a same-named device here — that's how `[[Lab/Devices/Router]]`
 * reaches the Lab's Router from a network that has a Router of its own.
 */
export function resolveUplink(device: Device, devices: Device[]): Device | null {
  if (device.uplinkPath) return devices.find((d) => pathMatches(d.path, device.uplinkPath as string)) ?? null;
  return resolveDevice(device.uplink, devices);
}

/** Every address in use on a segment, as integers — what "next free" has to avoid. */
export function usedIn(net: Network, segment: Segment): number[] {
  const key = segmentKey(segment);
  const held = net.placements
    .filter((p) => p.segment !== null && segmentKey(p.segment) === key && p.ipInt !== null && p.device.status !== "retired")
    .map((p) => p.ipInt as number);
  return [...held, ...virtualIn(net, segment)];
}

/** HSRP/VRRP/GLBP virtual addresses inside a segment: nobody's own, but never free. */
export function virtualIn(net: Network, segment: Segment): number[] {
  if (!segment.cidr) return [];
  const cidr = segment.cidr;
  return net.devices
    .filter((d) => d.status !== "retired")
    .flatMap((d) => d.fhrp.map((e) => (e.vip ? ipToInt(e.vip) : null)))
    .filter((ip): ip is number => ip !== null && inSubnet(ip, cidr));
}

export interface FreeAddressOptions {
  /** Keep out of the DHCP pool — right for a server, wrong for a phone. */
  avoidPool?: boolean;
  /** Keep out of the segment's reserved ranges. */
  avoidReserved?: boolean;
  from?: string;
}

/** The address to offer for a new device on this segment, or null if there is nothing sensible. */
export function nextFreeIn(net: Network, segment: Segment, opts: FreeAddressOptions = {}): string | null {
  if (!segment.cidr) return null;
  const avoid: IpRange[] = [];
  if (opts.avoidPool !== false && segment.pool) avoid.push(segment.pool);
  if (opts.avoidReserved !== false) avoid.push(...segment.reserved);
  const gateway = segment.gateway === null ? null : ipToInt(segment.gateway);
  const used = usedIn(net, segment);
  if (gateway !== null) used.push(gateway);
  const from = opts.from ? ipToInt(opts.from) ?? undefined : undefined;
  return nextFreeIp(segment.cidr, { used, avoid, from });
}

/** Is this address inside the segment's DHCP pool? Cheap, but asked in three places. */
export function inPool(ipInt: number, segment: Segment): boolean {
  return segment.pool !== null && inRange(ipInt, segment.pool);
}

export function isReserved(ipInt: number, segment: Segment): boolean {
  return inAnyRange(ipInt, segment.reserved);
}

/** Devices on a segment, sorted by address so the listing reads like a subnet walk. */
export function devicesOn(net: Network, segment: Segment): Placement[] {
  const key = segmentKey(segment);
  return net.placements
    .filter((p) => p.segment !== null && segmentKey(p.segment) === key)
    .sort((a, b) => {
      if (a.iface.ip && b.iface.ip) return compareIps(a.iface.ip, b.iface.ip);
      if (a.iface.ip) return -1;
      if (b.iface.ip) return 1;
      return a.device.title.localeCompare(b.device.title);
    });
}

export interface ParentLink {
  device: Device;
  /** The device it plugs into, once resolved and once any loop has been cut. */
  parent: Device | null;
  /** Named an uplink that matched no device, here or in another network. */
  detached: boolean;
  /** The uplink is a device in another network: not detached, but not drawn as a parent here. */
  external: boolean;
  /** The parent this link originally named, when it had to be cut to break a loop. */
  cutParent: string | null;
  /** Port at the parent's end. */
  port: number | null;
  /** Port at this device's own end. */
  localPort: number | null;
}

/**
 * Resolves every `uplink:` and cuts any loop it finds.
 *
 * A loop is not hypothetical — two switches each naming the other as its uplink is an easy typo,
 * and a tidy-tree layout over a cyclic graph never terminates. The link that closes the loop is
 * cut for layout purposes and remembered in `cutParent`, so the diagram still draws and the health
 * panel can still report the mistake.
 */
export function parentLinks(devices: Device[], elsewhere: ReadonlySet<string> = new Set()): ParentLink[] {
  const byPath = new Map(devices.map((d) => [d.path, d]));
  const rows: ParentLink[] = devices.map((device) => {
    const target = resolveUplink(device, devices);
    const parent = target && target.path !== device.path ? target : null;
    const external = parent === null && elsewhere.has(device.path);
    return {
      device,
      parent,
      detached: device.uplink !== null && parent === null && !external,
      external,
      // A device naming itself is its own kind of loop, and the only one worth calling out here.
      cutParent: target && target.path === device.path ? device.path : null,
      port: device.uplinkPort,
      localPort: device.localPort,
    };
  });
  const parentOf = new Map(rows.map((r) => [r.device.path, r.parent?.path ?? null]));

  for (const row of rows) {
    const seen = new Set<string>([row.device.path]);
    let cursor = parentOf.get(row.device.path) ?? null;
    while (cursor) {
      if (seen.has(cursor)) {
        row.cutParent = row.parent?.path ?? cursor;
        row.parent = null;
        parentOf.set(row.device.path, null);
        break;
      }
      seen.add(cursor);
      if (!byPath.has(cursor)) break;
      cursor = parentOf.get(cursor) ?? null;
    }
  }
  return rows;
}

/**
 * The ports of a device's uplink, from its own point of view: `:24⇄1` reads "lands on their port 24,
 * leaves our port 1". Either half may be unrecorded — a wireless uplink has no ports at all.
 */
export function linkPorts(device: { uplinkPort: number | null; localPort: number | null }): string {
  if (device.uplinkPort === null && device.localPort === null) return "";
  if (device.localPort === null) return `:${device.uplinkPort}`;
  if (device.uplinkPort === null) return `:?⇄${device.localPort}`;
  return `:${device.uplinkPort}⇄${device.localPort}`;
}

/** Addresses with no segment at all — the ones a new segment note would explain. */
export function unplaced(net: Network): Placement[] {
  return net.placements.filter((p) => p.segment === null && p.ipInt !== null);
}

/** The paths of this network's devices whose uplink is in another network — for parentLinks. */
export function externalPaths(net: Network): Set<string> {
  return new Set(net.external.map((l) => l.from.device.path));
}
