// Frontmatter → model. No Obsidian imports: the store hands over a plain object and this decides
// what it means, so every awkward real-world spelling can be tested without a vault.
//
// The governing rule is tolerance. These notes are written by hand and predate the plugin —
// HomePi's address field is a list of prose lines like
// `192.168.0.42 /24 (wlan0, LAN, static — router direct, was 192.168.5.20 …)`. Refusing to read
// that would mean rewriting the user's notes to suit the code, which is backwards. Anything not
// understood is kept in `note` rather than dropped.

import { secretKeys } from "./customer";
import { parseChanges } from "./changelog";
import { DeviceType, normaliseTypeId } from "./deviceTypes";
import { isIpv6, normaliseMac, parseAddress, parseCidr, parseRange } from "./ip";
import { canonicalConnector, canonicalStandard } from "./ethernet";
import { mediumFrom, parsePortList, parseSpeeds } from "./ports";
import { PortChannel, Stp, featureId, modeFrom, protocolFrom, stpModeFrom } from "./switching";
import { areaFrom, BgpConfig, BgpNeighbour, EigrpConfig, OspfConfig, OspfNetwork, Redist, REDISTRIBUTABLE, Routing, StaticRoute } from "./routing";
import { FhrpEntry, fhrpProtocolFrom } from "./fhrp";
import { Assignment, Device, DevicePower, DeviceStatus, Iface, IpRange, PortConfig, PortGroup, Segment } from "./types";

type Fm = Record<string, unknown>;

/** Frontmatter keys are matched case- and separator-insensitively: `dhcp_range`, `DHCP Range`. */
function fold(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/g, "");
}

export function pick(fm: Fm, ...keys: string[]): unknown {
  const wanted = keys.map(fold);
  for (const [k, v] of Object.entries(fm)) {
    if (wanted.includes(fold(k)) && v !== null && v !== undefined && v !== "") return v;
  }
  return undefined;
}

function asList(value: unknown): unknown[] {
  if (value === undefined || value === null || value === "") return [];
  return Array.isArray(value) ? value.filter((v) => v !== null && v !== undefined && v !== "") : [value];
}

function asString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function asNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  // `vlan: "[[VLAN 20 — IoT]]"` is a link, not a number; take the first integer in it.
  const digits = /-?\d+/.exec(String(value));
  if (!digits) return null;
  const n = Number(digits[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Like `asNumber`, but keeps the fractional part.
 *
 * Watts are routinely fractional — a switch idles at 2.74 W — where VLAN ids and port numbers never
 * are, so the integer-only reader stays as it is and power uses this instead.
 */
function asDecimal(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const match = /-?\d+(\.\d+)?/.exec(String(value).replace(/,/g, ""));
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

/** `[[Network/Devices/Router|Router]]` → `Router`. Plain text passes through. */
export function linkText(value: unknown): string | null {
  const raw = asString(value);
  if (raw === null) return null;
  const inner = /^\[\[(.+?)\]\]$/.exec(raw);
  const body = inner ? inner[1] : raw;
  const noAlias = body.split("|")[0].split("#")[0];
  const base = noAlias.split("/").pop() ?? noAlias;
  return base.replace(/\.md$/i, "").trim() || null;
}

/** `[[Lab/Devices/Router|Router]]` → `Lab/Devices/Router`; a bare name (no folder) → null. */
export function linkPath(value: unknown): string | null {
  const raw = asString(value);
  if (raw === null) return null;
  const inner = /^\[\[(.+?)\]\]$/.exec(raw);
  const body = (inner ? inner[1] : raw).split("|")[0].split("#")[0].replace(/\.md$/i, "").trim();
  return body.includes("/") ? body : null;
}

const IFACE_NAME = /\b(eth\d+|en[a-z0-9]+|wlan\d+|wl[a-z0-9]+|wg\d+|br\d+|bond\d+|vlan\d+|lo|tun\d+|tap\d+|usb\d+)\b/i;
const ASSIGNMENTS: Record<string, Assignment> = { static: "static", dhcp: "dhcp", reserved: "reserved", fixed: "static", manual: "static" };

function assignmentIn(text: string): Assignment {
  const found = text.toLowerCase().match(/\b(static|dhcp|reserved|fixed|manual)\b/);
  return found ? ASSIGNMENTS[found[1]] : "unknown";
}

function vlanIn(text: string): number | null {
  const tagged = /\bvlan\s*[:#]?\s*(\d{1,4})\b/i.exec(text);
  return tagged ? Number(tagged[1]) : null;
}

/**
 * One address line, however it was written. Handles the structured form (`ip:` plus siblings),
 * the prose form, and the mapping form inside an `interfaces:` list.
 */
export function parseIfaceEntry(entry: unknown, fallbackName: string): Iface | null {
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const fm = entry as Fm;
    const addr = asString(pick(fm, "ip", "address", "addr"));
    const parsed = addr ? parseAddress(addr) : null;
    return {
      name: asString(pick(fm, "name", "interface", "iface", "if")) ?? fallbackName,
      ip: parsed?.ip ?? null,
      prefix: parsed?.prefix ?? asNumber(pick(fm, "prefix", "cidr")) ?? null,
      vlan: asNumber(pick(fm, "vlan", "vid")),
      mac: normaliseMac(asString(pick(fm, "mac", "hwaddr")) ?? ""),
      assign: (asString(pick(fm, "assign", "assignment", "mode")) ?? "").toLowerCase() in ASSIGNMENTS
        ? ASSIGNMENTS[(asString(pick(fm, "assign", "assignment", "mode")) ?? "").toLowerCase()]
        : "unknown",
      note: asString(pick(fm, "note", "comment")) ?? "",
    };
  }

  const text = asString(entry);
  if (text === null) return null;
  if (isIpv6(text)) return null; // recorded elsewhere; never fed to the address maths
  const parsed = parseAddress(text);
  if (!parsed) return null;

  // Everything the address itself didn't claim is prose: keep it, and mine it for the three
  // things that are worth acting on — which interface, how it was assigned, which VLAN.
  const remainder = text.replace(/^\s*\d{1,3}(\.\d{1,3}){3}\s*(\/\s*\d{1,2})?/, "").trim();
  const name = IFACE_NAME.exec(text)?.[1]?.toLowerCase() ?? fallbackName;
  return {
    name,
    ip: parsed.ip,
    prefix: parsed.prefix,
    vlan: vlanIn(text),
    mac: null,
    assign: assignmentIn(text),
    note: remainder.replace(/^[\s(,—–-]+|[\s),]+$/g, ""),
  };
}

/** `managed: true`, `managed: unmanaged`, `managed: web-smart` — all of which people write. */
function managedFrom(value: unknown): boolean | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (/^(un|non)[- ]?managed$|^dumb$|^no$|^false$/.test(text)) return false;
  if (/managed|smart|cli|web|snmp|^yes$|^true$/.test(text)) return true;
  return null;
}

const STATUSES: DeviceStatus[] = ["active", "planned", "offline", "retired"];

function statusOf(raw: string | null): DeviceStatus {
  const text = (raw ?? "").trim().toLowerCase();
  if (STATUSES.includes(text as DeviceStatus)) return text as DeviceStatus;
  // The vault's existing device notes say things like "Active" or "In Progress".
  if (/(^|\b)(up|online|live|in use)\b/.test(text)) return "active";
  if (/(^|\b)(plan|todo|ordered|wanted|in progress)/.test(text)) return "planned";
  if (/(^|\b)(down|off|unplugged)/.test(text)) return "offline";
  if (/(^|\b)(retired|sold|dead|decommission)/.test(text)) return "retired";
  return "active";
}

/** A DNS label from the note title: lower case, spaces to hyphens, nothing exotic left. */
export function hostnameFrom(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63) || "device"
  );
}

function portConfigFrom(value: unknown): PortConfig[] {
  const out: PortConfig[] = [];
  for (const entry of asList(value)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fm = entry as Fm;
    const port = asNumber(pick(fm, "port", "interface", "no"));
    if (port === null) continue;
    const mode = (asString(pick(fm, "mode", "type")) ?? "access").toLowerCase() === "trunk" ? "trunk" : "access";
    const connector = canonicalConnector(asString(pick(fm, "connector", "socket", "form", "cage")));
    const standard = canonicalStandard(asString(pick(fm, "standard", "phy", "pmd", "transceiver", "optic")));
    const speeds = parseSpeeds(pick(fm, "speeds", "speed", "rates"));
    const shut = pick(fm, "shutdown", "shut", "disabled", "admin down");
    out.push({
      port,
      mode,
      vlan: asNumber(pick(fm, "vlan", "nativevlan", "accessvlan", "vid")),
      allowed: asList(pick(fm, "allowed", "allowedvlans", "tagged")).map((v) => asNumber(v)).filter((n): n is number => n !== null),
      label: asString(pick(fm, "label", "note", "description")),
      medium: mediumFrom(pick(fm, "medium", "presentation", "physical"), connector, pick(fm, "speeds", "speed"), standard),
      connector,
      speeds,
      standard,
      features: asList(pick(fm, "features", "protocols", "guards")).map((v) => featureId(String(v))).filter(Boolean),
      voiceVlan: asNumber(pick(fm, "voice vlan", "voicevlan", "voice")),
      shutdown: shut !== undefined && /^(true|yes|1|shut|shutdown|down|disabled)$/i.test(String(shut).trim()),
    });
  }
  return out.sort((a, b) => a.port - b.port);
}

/** The hardware blocks: one entry per range of identical ports. */
function portGroupsFrom(value: unknown): PortGroup[] {
  const out: PortGroup[] = [];
  for (const entry of asList(value)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fm = entry as Fm;
    const ports = parsePortList(pick(fm, "ports", "port", "range"));
    if (ports.length === 0) continue;
    const connector = canonicalConnector(asString(pick(fm, "connector", "socket", "form", "cage")));
    const standard = canonicalStandard(asString(pick(fm, "standard", "phy", "pmd", "transceiver", "optic")));
    const poe = pick(fm, "poe", "poweroverethernet");
    out.push({
      ports,
      medium: mediumFrom(pick(fm, "medium", "presentation", "physical"), connector, pick(fm, "speeds", "speed"), standard),
      connector,
      speeds: parseSpeeds(pick(fm, "speeds", "speed", "rates")),
      standard,
      poe: poe === undefined ? null : !/^(false|no|0|none)$/i.test(String(poe)),
      label: asString(pick(fm, "label", "note", "description")),
    });
  }
  return out;
}

/** `port_channels:` — one entry per bundle: its number, member ports, protocol and mode. */
function portChannelsFrom(value: unknown): PortChannel[] {
  const out: PortChannel[] = [];
  for (const entry of asList(value)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fm = entry as Fm;
    const id = asNumber(pick(fm, "id", "channel", "po", "port channel", "group", "number", "name"));
    const ports = parsePortList(pick(fm, "ports", "members", "interfaces"));
    if (id === null || ports.length === 0) continue;
    const mode = modeFrom(pick(fm, "mode"));
    out.push({ id, ports, protocol: protocolFrom(pick(fm, "protocol", "type", "lag"), mode), mode, label: asString(pick(fm, "label", "note", "description")) });
  }
  return out.sort((a, b) => a.id - b.id);
}

/** `stp_mode: rapid-pvst`, `stp_priority: 4096` — or `spanning_tree:` as either. */
function stpFrom(fm: Fm): Stp {
  const raw = pick(fm, "stp mode", "stpmode", "spanning tree", "spanningtree", "stp");
  const priority = asNumber(pick(fm, "stp priority", "stppriority", "bridge priority", "bridgepriority"));
  return { mode: stpModeFrom(raw), priority: priority === null ? null : priority };
}

// ── Routing ──────────────────────────────────────────────────────────────────

function asFm(value: unknown): Fm | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Fm) : null;
}

/** Yes/no as notes write it. */
function asBool(value: unknown): boolean | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean") return value;
  const t = String(value).trim().toLowerCase();
  if (/^(true|yes|y|1|on|enabled?)$/.test(t)) return true;
  if (/^(false|no|n|0|off|disabled?)$/.test(t)) return false;
  return null;
}

function redistFrom(value: unknown): Redist[] {
  const items = asList(value).flatMap((v) => String(v).split(/[,\s]+/));
  return [...new Set(items.map((v) => v.trim().toLowerCase()).filter((v): v is Redist => (REDISTRIBUTABLE as readonly string[]).includes(v)))];
}

/** `0.0.0.0/0 via 192.0.2.1`, IOS's `0.0.0.0 0.0.0.0 192.0.2.1 [distance]`, or a mapping. */
export function staticRouteFrom(entry: unknown): StaticRoute | null {
  const o = asFm(entry);
  if (o) {
    const to = asString(pick(o, "to", "prefix", "destination", "network", "dest"));
    const via = asString(pick(o, "via", "next hop", "nexthop", "gateway", "gw"));
    if (!to || !via) return null;
    return { to, via, distance: asNumber(pick(o, "distance", "ad", "admin distance")), label: asString(pick(o, "label", "description", "name")) };
  }
  const text = asString(entry);
  if (!text) return null;
  const via = /^(.+?)\s+via\s+(\S+)(?:\s+(\d+))?/i.exec(text);
  if (via) return { to: via[1].trim(), via: via[2], distance: via[3] ? Number(via[3]) : null, label: null };
  const t = text.replace(/^ip route\s+/i, "").split(/\s+/);
  if (t.length >= 3 && /^\d+\.\d+\.\d+\.\d+$/.test(t[1])) return { to: `${t[0]} ${t[1]}`, via: t[2], distance: t[3] && /^\d+$/.test(t[3]) ? Number(t[3]) : null, label: null };
  if (t.length >= 2) return { to: t[0], via: t[1], distance: t[2] && /^\d+$/.test(t[2]) ? Number(t[2]) : null, label: null };
  return null;
}

/** A network statement as written, with a `[[segment]]` link reduced to its name. */
function statementText(text: string): string {
  return text.trim().startsWith("[[") ? linkText(text) ?? text : text;
}

function ospfNetworkFrom(entry: unknown): OspfNetwork | null {
  const o = asFm(entry);
  if (o) {
    const network = asString(pick(o, "network", "prefix", "segment", "vlan", "interface"));
    if (!network) return null;
    const type = (asString(pick(o, "type", "network type")) ?? "").toLowerCase();
    return {
      network: statementText(network),
      area: areaFrom(pick(o, "area")),
      passive: asBool(pick(o, "passive", "passive interface")) ?? false,
      hello: asNumber(pick(o, "hello", "hello interval")),
      dead: asNumber(pick(o, "dead", "dead interval")),
      type: /point|p2p/.test(type) ? "point-to-point" : /broadcast/.test(type) ? "broadcast" : null,
    };
  }
  const text = asString(entry);
  if (!text) return null;
  const m = /^(.*?)\s+area\s+(\S+)/i.exec(text);
  return { network: (m ? m[1] : text).replace(/^network\s+/i, "").trim(), area: m ? areaFrom(m[2]) : null, passive: false, hello: null, dead: null, type: null };
}

function ospfFrom(value: unknown): OspfConfig | null {
  if (value === undefined || value === null || value === false) return null;
  const o = asFm(value) ?? {};
  return {
    process: asNumber(pick(o, "process", "process id", "pid")),
    routerId: asString(pick(o, "router id", "routerid", "rid")),
    networks: asList(pick(o, "networks", "network", "interfaces")).map(ospfNetworkFrom).filter((n): n is OspfNetwork => n !== null),
    defaultOriginate: asBool(pick(o, "default originate", "default information originate", "default")) ?? false,
    redistribute: redistFrom(pick(o, "redistribute")),
  };
}

function eigrpFrom(value: unknown): EigrpConfig | null {
  if (value === undefined || value === null || value === false) return null;
  const o = asFm(value);
  if (!o) return { as: asNumber(value), routerId: null, networks: [], redistribute: [] };
  return {
    as: asNumber(pick(o, "as", "asn", "autonomous system")),
    routerId: asString(pick(o, "router id", "routerid", "rid")),
    networks: asList(pick(o, "networks", "network")).map((e) => {
      const n = asFm(e);
      if (n) {
        const network = asString(pick(n, "network", "prefix", "segment", "vlan"));
        return network ? { network: statementText(network), passive: asBool(pick(n, "passive")) ?? false } : null;
      }
      const text = asString(e);
      return text ? { network: text.replace(/^network\s+/i, ""), passive: false } : null;
    }).filter((n): n is { network: string; passive: boolean } => n !== null),
    redistribute: redistFrom(pick(o, "redistribute")),
  };
}

function bgpNeighbourFrom(entry: unknown): BgpNeighbour | null {
  const o = asFm(entry);
  if (o) {
    const ip = asString(pick(o, "ip", "address", "neighbour", "neighbor", "peer"));
    if (!ip) return null;
    return { ip, remoteAs: asNumber(pick(o, "remote as", "remoteas", "as", "asn")), description: asString(pick(o, "description", "label", "name")), multihop: asBool(pick(o, "multihop", "ebgp multihop")) ?? false };
  }
  const text = asString(entry);
  if (!text) return null;
  const m = /^(?:neighbou?r\s+)?(\S+)(?:\s+remote-?as\s+(\d+))?/i.exec(text);
  return m ? { ip: m[1], remoteAs: m[2] ? Number(m[2]) : null, description: null, multihop: false } : null;
}

function bgpFrom(value: unknown): BgpConfig | null {
  if (value === undefined || value === null || value === false) return null;
  const o = asFm(value);
  if (!o) return { as: asNumber(value), routerId: null, networks: [], neighbours: [], defaultOriginate: false, redistribute: [] };
  return {
    as: asNumber(pick(o, "as", "asn", "local as")),
    routerId: asString(pick(o, "router id", "routerid", "rid")),
    networks: asList(pick(o, "networks", "network")).map((v) => asString(v)).filter((v): v is string => v !== null),
    neighbours: asList(pick(o, "neighbours", "neighbors", "peers", "neighbour", "neighbor")).map(bgpNeighbourFrom).filter((n): n is BgpNeighbour => n !== null),
    defaultOriginate: asBool(pick(o, "default originate", "default")) ?? false,
    redistribute: redistFrom(pick(o, "redistribute")),
  };
}

function routingFrom(fm: Fm): Routing {
  return {
    routes: asList(pick(fm, "routes", "static routes", "ip routes", "route")).map(staticRouteFrom).filter((r): r is StaticRoute => r !== null),
    ospf: ospfFrom(pick(fm, "ospf")),
    eigrp: eigrpFrom(pick(fm, "eigrp")),
    bgp: bgpFrom(pick(fm, "bgp")),
  };
}

function fhrpFrom(value: unknown): FhrpEntry[] {
  return asList(value)
    .map((entry): FhrpEntry | null => {
      const o = asFm(entry);
      if (!o) return null;
      const vip = asString(pick(o, "vip", "virtual ip", "virtual address", "address", "ip"));
      return {
        protocol: fhrpProtocolFrom(asString(pick(o, "protocol", "type", "kind"))),
        group: asNumber(pick(o, "group", "id", "vrid")),
        vip: vip ? parseAddress(vip)?.ip ?? vip : null,
        priority: asNumber(pick(o, "priority", "prio")),
        preempt: asBool(pick(o, "preempt")),
        version: asNumber(pick(o, "version")),
        label: asString(pick(o, "label", "description", "name")),
      };
    })
    .filter((e): e is FhrpEntry => e !== null);
}

export interface NoteInput {
  path: string;
  basename: string;
  frontmatter: Fm;
  mtime: number;
}

export function deviceFromNote(note: NoteInput, types: DeviceType[]): Device {
  const fm = note.frontmatter;
  const title = asString(pick(fm, "name", "device name")) ?? note.basename;

  // Interfaces come from an explicit list when there is one, and otherwise from the flat fields.
  // Both may be present: a device with `ip:` for its main address and `interfaces:` for the rest.
  const ifaces: Iface[] = [];
  const flatIp = pick(fm, "ip", "ipv4", "address");
  const flatMac = normaliseMac(asString(pick(fm, "mac", "hwaddr", "macaddress")) ?? "");
  const flatVlan = asNumber(pick(fm, "vlan", "vid"));
  const flatAssign = (asString(pick(fm, "assign", "assignment")) ?? "").toLowerCase();

  for (const entry of asList(flatIp)) {
    const iface = parseIfaceEntry(entry, "primary");
    if (iface) ifaces.push(iface);
  }
  for (const entry of asList(pick(fm, "interfaces", "nics", "ports list"))) {
    const iface = parseIfaceEntry(entry, `if${ifaces.length}`);
    if (iface) ifaces.push(iface);
  }

  // Flat `mac:`/`vlan:` belong to the first address unless that address brought its own.
  if (ifaces.length > 0) {
    if (flatMac && !ifaces[0].mac) ifaces[0].mac = flatMac;
    if (flatVlan !== null && ifaces[0].vlan === null) ifaces[0].vlan = flatVlan;
    if (ifaces[0].assign === "unknown" && flatAssign in ASSIGNMENTS) ifaces[0].assign = ASSIGNMENTS[flatAssign];
  } else if (flatMac || flatVlan !== null) {
    // A device known only by MAC — a DHCP client you want a reservation for — is still a device.
    ifaces.push({ name: "primary", ip: null, prefix: null, vlan: flatVlan, mac: flatMac, assign: flatAssign in ASSIGNMENTS ? ASSIGNMENTS[flatAssign] : "unknown", note: "" });
  }

  const rawType = asString(pick(fm, "device", "device type", "devicetype", "kind", "role"));
  return {
    path: note.path,
    title,
    hostname: asString(pick(fm, "hostname", "host")) ?? hostnameFrom(title),
    type: rawType ? normaliseTypeId(rawType, types) : "other",
    status: statusOf(asString(pick(fm, "status", "state"))),
    location: asString(pick(fm, "location", "room", "site")),
    make: asString(pick(fm, "make", "manufacturer", "brand", "vendor")),
    model: asString(pick(fm, "model", "model number", "model no")),
    serial: asString(pick(fm, "serial", "serial number", "serial no", "s/n")),
    firmware: asString(pick(fm, "firmware", "firmware version", "os version")),
    warranty: asString(pick(fm, "warranty", "warranty end", "warranty until", "warranty expires")),
    secretKeys: secretKeys(fm),
    ifaces,
    uplink: linkText(pick(fm, "uplink", "connectedto", "parent", "upstream")),
    uplinkPath: linkPath(pick(fm, "uplink", "connectedto", "parent", "upstream")),
    uplinkPort: asNumber(pick(fm, "uplink port", "uplinkport", "remote port", "port on uplink", "parentport", "far port")),
    localPort: asNumber(pick(fm, "local port", "localport", "own port", "this port", "near port", "uplink local port")),
    cable: asString(pick(fm, "cable", "cable label", "cable id")),
    patch: linkText(pick(fm, "patch", "patch panel", "via")),
    patchPort: asNumber(pick(fm, "patch port", "panel port")),
    managed: managedFrom(pick(fm, "managed", "management", "managed?")),
    ports: asNumber(pick(fm, "ports", "port count", "portcount")),
    poePorts: asList(pick(fm, "poe ports", "poeports", "poe")).map((v) => asNumber(v)).filter((n): n is number => n !== null),
    power: powerFrom(fm),
    portGroups: portGroupsFrom(pick(fm, "port groups", "portgroups", "port hardware", "porttypes", "port types")),
    portConfig: portConfigFrom(pick(fm, "port config", "portconfig", "port map", "portmap")),
    portChannels: portChannelsFrom(pick(fm, "port channels", "portchannels", "lags", "lag", "etherchannels", "bonds")),
    stp: stpFrom(fm),
    routing: routingFrom(fm),
    fhrp: fhrpFrom(pick(fm, "fhrp", "first hop redundancy", "gateway redundancy", "hsrp", "vrrp", "glbp", "standby")),
    services: asList(pick(fm, "services", "service")).map((v) => linkText(v)).filter((s): s is string => s !== null),
    ipv6: asList(pick(fm, "ipv6", "ip6")).map((v) => asString(v)).filter((s): s is string => s !== null),
    notes: asString(pick(fm, "purpose", "notes", "description")),
    changes: parseChanges(pick(fm, "changes", "change log", "changelog", "history")),
    mtime: note.mtime,
  };
}

/**
 * Power fields.
 *
 * `watts: 6.2` and `watts: "6.2 W"` both work, because one of those is what a person types after
 * reading a label. A class is accepted as `6`, `"class 6"` or `"6 (PoE++)"` for the same reason.
 */
function powerFrom(fm: Record<string, unknown>): DevicePower {
  const poeClass = asNumber(pick(fm, "poe class", "poeclass", "class"));
  const poeWatts = asDecimal(pick(fm, "poe watts", "poewatts", "poe draw", "poedraw"));
  const flag = pick(fm, "poe powered", "poepowered", "powered by poe", "poweredbypoe");
  return {
    watts: asDecimal(pick(fm, "watts", "power", "power watts", "powerwatts", "draw", "idle watts")),
    wattsMax: asDecimal(pick(fm, "watts max", "wattsmax", "max watts", "maxwatts", "peak watts", "power max")),
    wattsEstimated: asDecimal(pick(fm, "watts estimated", "wattsestimated", "estimated watts", "estimatedwatts")),
    measuredWatts: asDecimal(pick(fm, "watts measured", "wattsmeasured", "measured watts", "measuredwatts")),
    measuredOn: asString(pick(fm, "measured on", "measuredon", "watts measured on")),
    poePowered: flag === undefined ? poeClass !== null || poeWatts !== null : !/^(false|no|0|none)$/i.test(String(flag)),
    // Only 0–8 exist; anything else is a typo and is better shown as absent than acted on.
    poeClass: poeClass !== null && poeClass >= 0 && poeClass <= 8 ? Math.round(poeClass) : null,
    poeWatts,
    poeBudget: asDecimal(pick(fm, "poe budget", "poebudget", "poe power budget", "power budget")),
    poeMaxPerPort: asDecimal(pick(fm, "poe max per port", "poemaxperport", "poe per port", "max per port")),
    poeStandard: asString(pick(fm, "poe standard", "poestandard", "poe type", "poetype")),
  };
}

function rangesFrom(value: unknown): IpRange[] {
  return asList(value)
    .map((v) => parseRange(String(v)))
    .filter((r): r is IpRange => r !== null);
}

export function segmentFromNote(note: NoteInput): Segment {
  const fm = note.frontmatter;
  const cidrText = asString(pick(fm, "cidr", "subnet", "network", "prefix")) ?? "";
  const poolText = asString(pick(fm, "dhcp range", "dhcprange", "pool", "dhcp", "dhcppool")) ?? "";
  return {
    path: note.path,
    title: asString(pick(fm, "name", "label")) ?? note.basename,
    vlanId: asNumber(pick(fm, "vlan", "vlanid", "vid")),
    cidr: cidrText ? parseCidr(cidrText) : null,
    cidrText,
    gateway: (() => {
      const g = asString(pick(fm, "gateway", "gw", "router"));
      return g ? parseAddress(g)?.ip ?? null : null;
    })(),
    pool: poolText ? parseRange(poolText) : null,
    poolText,
    reserved: rangesFrom(pick(fm, "reserved", "reservedrange", "excluded")),
    colour: asString(pick(fm, "colour", "color")),
    purpose: asString(pick(fm, "purpose", "description", "notes")),
    allow: asList(pick(fm, "allow", "may reach", "may_reach", "reaches")).map(linkText).filter((t): t is string => !!t),
    deny: asList(pick(fm, "deny", "block", "blocked")).map(linkText).filter((t): t is string => !!t),
  };
}

/** Does this note's `tags:` (plus any inline tags the cache found) carry the marker tag? */
export function hasTag(tags: string[], marker: string): boolean {
  const want = marker.replace(/^#/, "").toLowerCase();
  return tags.some((t) => {
    const tag = t.replace(/^#/, "").toLowerCase();
    // A nested tag counts for its parent: `Network/Device/Static` is still a device.
    return tag === want || tag.startsWith(want + "/");
  });
}
