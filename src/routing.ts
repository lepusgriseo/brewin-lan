// Layer 3: static routes, OSPF, EIGRP and BGP as recorded on each router, and what they add up to.
// Pure, no Obsidian imports.
//
// This is a planner, not a router. It reads the few facts that decide whether a design works
// (which networks each protocol runs on, areas, AS numbers, neighbours, timers) and works out the
// routing table each router would end up with, the way IOS would: connected first, then static,
// then what each protocol learns from its neighbours, chosen by administrative distance. From that
// it can say whether traffic the Rules tab allows can actually get there, and back.
//
// What it leaves out, on purpose: metrics beyond a hop count, OSPF LSA types and area kinds, BGP
// attributes other than AS-path length, route maps, and anything IPv6. iBGP is treated as if
// next-hop-self were set. A router with no routing recorded isn't simulated at all, because "not
// written down" mustn't be read as "has no routes".

import { formatCidr, inSubnet, intToIp, ipToInt, maskOf, networkOf } from "./ip";
import { Network, segmentKey, segmentLabel } from "./network";
import { namesTarget } from "./rules";
import { parseSubnetInput } from "./subnet";
import type { Cidr, Device, Iface, Segment } from "./types";

// ── What a note records ──────────────────────────────────────────────────────────────────────────

export const REDISTRIBUTABLE = ["connected", "static", "ospf", "eigrp", "bgp"] as const;
export type Redist = (typeof REDISTRIBUTABLE)[number];

export interface StaticRoute {
  /** As written: `0.0.0.0/0`, `10.0.0.0 255.0.0.0`. */
  to: string;
  /** Next-hop address as written. */
  via: string;
  /** Administrative distance; null is the default of 1. A higher one makes a floating static. */
  distance: number | null;
  label: string | null;
}

export type OspfNetworkType = "broadcast" | "point-to-point";

export interface OspfNetwork {
  /** A network statement: `10.0.12.0/30`, `10.0.12.0 0.0.0.3` (wildcard), or a segment's name. */
  network: string;
  area: number | null;
  passive: boolean;
  /** Timers and type on the interfaces it matches; null is the IOS default (10 s, 4 × hello, broadcast). */
  hello: number | null;
  dead: number | null;
  type: OspfNetworkType | null;
}

export interface OspfConfig {
  process: number | null;
  routerId: string | null;
  networks: OspfNetwork[];
  defaultOriginate: boolean;
  redistribute: Redist[];
}

export interface EigrpNetwork {
  network: string;
  passive: boolean;
}

export interface EigrpConfig {
  as: number | null;
  routerId: string | null;
  networks: EigrpNetwork[];
  redistribute: Redist[];
}

export interface BgpNeighbour {
  ip: string;
  remoteAs: number | null;
  description: string | null;
  /** ebgp-multihop (or a loopback peering): the neighbour needn't be on a connected network. */
  multihop: boolean;
}

export interface BgpConfig {
  as: number | null;
  routerId: string | null;
  /** `network` statements: advertised only when the table holds exactly that prefix. */
  networks: string[];
  neighbours: BgpNeighbour[];
  defaultOriginate: boolean;
  redistribute: Redist[];
}

export interface Routing {
  routes: StaticRoute[];
  ospf: OspfConfig | null;
  eigrp: EigrpConfig | null;
  bgp: BgpConfig | null;
}

export const NO_ROUTING: Routing = { routes: [], ospf: null, eigrp: null, bgp: null };

/** Anything routing-related written down at all. */
export function hasRouting(r: Routing): boolean {
  return r.routes.length > 0 || r.ospf !== null || r.eigrp !== null || r.bgp !== null;
}

/** Types that route, so the profile offers routing on them even before anything is recorded. */
export const ROUTING_TYPES = ["router", "firewall", "l3-switch"];

export const AD: Record<string, number> = { connected: 0, static: 1, ebgp: 20, eigrp: 90, ospf: 110, "eigrp-ex": 170, ibgp: 200 };
export const OSPF_HELLO = 10;

// ── Reading statements ───────────────────────────────────────────────────────────────────────────

/** An IPv4 prefix from a network statement or route: `/len`, a netmask, or a wildcard. */
export function prefixOf(text: string): Cidr | null {
  const parsed = parseSubnetInput(text.replace(/\barea\b.*$/i, "").trim());
  if (!parsed.ok || parsed.input.address.version !== 4) return null;
  const ip = Number(parsed.input.address.value);
  return { network: networkOf(ip, parsed.input.prefix), prefix: parsed.input.prefix };
}

/** `0.0.0.1` or `1` → 1. Areas are 32-bit numbers that IOS also writes dotted. */
export function areaFrom(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  return ipToInt(text);
}

export function formatArea(area: number | null): string {
  return area === null ? "?" : String(area);
}

/** Router IDs are dotted quads; any other spelling won't be accepted by a router. */
export function validRouterId(text: string): boolean {
  return ipToInt(text) !== null;
}

// ── Interfaces with an address ───────────────────────────────────────────────────────────────────

export interface L3If {
  device: Device;
  iface: Iface;
  ip: number;
  prefix: number;
  cidr: Cidr;
  /** Same key for every address on one subnet: the segment's, else the computed network. */
  key: string;
  /** For messages: `VLAN 10 · Users`, or `10.0.12.0/30`. */
  label: string;
  segment: Segment | null;
}

/** Every IPv4 interface whose subnet is known: its own prefix, else its segment's. */
export function l3Ifaces(net: Network, devices: Device[] = net.devices): L3If[] {
  const keep = new Set(devices.map((d) => d.path));
  const out: L3If[] = [];
  for (const p of net.placements) {
    if (p.ipInt === null || !keep.has(p.device.path)) continue;
    const prefix = p.iface.prefix ?? p.segment?.cidr?.prefix ?? null;
    if (prefix === null) continue;
    const cidr = { network: networkOf(p.ipInt, prefix), prefix };
    const seg = p.segment && p.segment.cidr && inSubnet(p.ipInt, p.segment.cidr) ? p.segment : null;
    out.push({
      device: p.device,
      iface: p.iface,
      ip: p.ipInt,
      prefix,
      cidr,
      key: seg ? `seg:${segmentKey(seg)}` : `net:${formatCidr(cidr)}`,
      label: seg ? segmentLabel(seg) : formatCidr(cidr),
      segment: seg,
    });
  }
  return out;
}

/** Whether a network statement covers an interface: by prefix, or by naming its segment. */
export function statementCovers(statement: string, l3: L3If): boolean {
  const cidr = prefixOf(statement);
  if (cidr) return inSubnet(l3.ip, cidr);
  const s = l3.segment;
  if (!s) return false;
  const name = statement.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("/").pop() ?? statement;
  return namesTarget(name, { key: segmentKey(s), name: s.title, label: s.title, segment: s });
}

/** How specific a statement is, so the longest match on an interface wins as on IOS. */
function specificity(statement: string, l3: L3If): number {
  return prefixOf(statement)?.prefix ?? l3.prefix;
}

/** The OSPF statement that puts an interface in an area, if any. */
export function ospfStatementFor(cfg: OspfConfig, l3: L3If): OspfNetwork | null {
  const hits = cfg.networks.filter((n) => statementCovers(n.network, l3));
  return hits.sort((a, b) => specificity(b.network, l3) - specificity(a.network, l3))[0] ?? null;
}

export function eigrpStatementFor(cfg: EigrpConfig, l3: L3If): EigrpNetwork | null {
  const hits = cfg.networks.filter((n) => statementCovers(n.network, l3));
  return hits.sort((a, b) => specificity(b.network, l3) - specificity(a.network, l3))[0] ?? null;
}

/** The router ID a protocol would use: the one written, else (as IOS) the highest loopback, else the highest address. */
export function effectiveRouterId(device: Device, written: string | null): { id: string | null; derived: boolean } {
  if (written) return { id: written, derived: false };
  const v4 = device.ifaces.filter((i) => i.ip !== null && ipToInt(i.ip) !== null);
  const loops = v4.filter((i) => /^lo|loopback/i.test(i.name));
  const pool = loops.length ? loops : v4;
  const best = pool.map((i) => ipToInt(i.ip as string) as number).sort((a, b) => b - a)[0];
  return { id: best === undefined ? null : intToIp(best), derived: true };
}

// ── Adjacencies ──────────────────────────────────────────────────────────────────────────────────

export interface Adjacency {
  protocol: "ospf" | "eigrp";
  a: L3If;
  b: L3If;
  up: boolean;
  /** Why it won't come up, or what's odd about it, as short clauses. */
  problems: { code: string; severity: "error" | "warn"; text: string }[];
}

function ospfOn(l3: L3If): OspfNetwork | null {
  const cfg = l3.device.routing.ospf;
  return cfg ? ospfStatementFor(cfg, l3) : null;
}

function eigrpOn(l3: L3If): EigrpNetwork | null {
  const cfg = l3.device.routing.eigrp;
  return cfg ? eigrpStatementFor(cfg, l3) : null;
}

/** Every pair of routers that share a subnet and both run a protocol on it, and whether they'd become neighbours. */
export function adjacencies(ifs: L3If[]): Adjacency[] {
  const out: Adjacency[] = [];
  const bySubnet = new Map<string, L3If[]>();
  for (const l of ifs) bySubnet.set(l.key, [...(bySubnet.get(l.key) ?? []), l]);
  for (const group of bySubnet.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (a.device.path === b.device.path) continue;
        const oa = ospfOn(a);
        const ob = ospfOn(b);
        if (oa && ob) {
          const problems: Adjacency["problems"] = [];
          if (oa.passive || ob.passive) {
            const who = [oa.passive ? a.device.title : null, ob.passive ? b.device.title : null].filter(Boolean).join(" and ");
            problems.push({ code: "ospf-passive-transit", severity: "warn", text: `${who} ${oa.passive && ob.passive ? "have" : "has"} it passive, so no hellos are sent` });
          }
          if (oa.area !== ob.area) problems.push({ code: "ospf-area-mismatch", severity: "error", text: `the areas differ (${formatArea(oa.area)} and ${formatArea(ob.area)})` });
          const ha = oa.hello ?? OSPF_HELLO;
          const hb = ob.hello ?? OSPF_HELLO;
          const da = oa.dead ?? ha * 4;
          const db = ob.dead ?? hb * 4;
          if (ha !== hb || da !== db) problems.push({ code: "ospf-timer-mismatch", severity: "error", text: `the timers differ (hello ${ha}/dead ${da} and hello ${hb}/dead ${db})` });
          if (a.prefix !== b.prefix) problems.push({ code: "ospf-mask-mismatch", severity: "error", text: `the subnet masks differ (/${a.prefix} and /${b.prefix})` });
          const ra = effectiveRouterId(a.device, a.device.routing.ospf?.routerId ?? null).id;
          const rb = effectiveRouterId(b.device, b.device.routing.ospf?.routerId ?? null).id;
          if (ra && ra === rb) problems.push({ code: "ospf-router-id-duplicate", severity: "error", text: `both use router ID ${ra}` });
          if ((oa.type ?? "broadcast") !== (ob.type ?? "broadcast")) {
            problems.push({ code: "ospf-type-mismatch", severity: "warn", text: `the network types differ (${oa.type ?? "broadcast"} and ${ob.type ?? "broadcast"}), so they may become neighbours but not install each other's routes` });
          }
          out.push({ protocol: "ospf", a, b, up: !problems.some((p) => p.severity === "error" || p.code === "ospf-passive-transit"), problems });
        }
        const ea = eigrpOn(a);
        const eb = eigrpOn(b);
        if (ea && eb) {
          const problems: Adjacency["problems"] = [];
          const asA = a.device.routing.eigrp?.as ?? null;
          const asB = b.device.routing.eigrp?.as ?? null;
          if (ea.passive || eb.passive) {
            const who = [ea.passive ? a.device.title : null, eb.passive ? b.device.title : null].filter(Boolean).join(" and ");
            problems.push({ code: "eigrp-passive-transit", severity: "warn", text: `${who} ${ea.passive && eb.passive ? "have" : "has"} it passive, so no hellos are sent` });
          }
          if (asA !== asB) problems.push({ code: "eigrp-as-mismatch", severity: "error", text: `the AS numbers differ (${asA ?? "?"} and ${asB ?? "?"})` });
          out.push({ protocol: "eigrp", a, b, up: problems.length === 0, problems });
        }
      }
    }
  }
  return out;
}

// ── BGP sessions ─────────────────────────────────────────────────────────────────────────────────

export interface BgpSession {
  from: Device;
  neighbour: BgpNeighbour;
  /** The device holding the neighbour's address, if it's documented here. */
  peer: Device | null;
  ibgp: boolean;
  up: boolean;
  problems: { code: string; severity: "error" | "warn" | "info"; text: string }[];
}

function ownerOf(ifs: L3If[], ip: number): L3If | null {
  return ifs.find((l) => l.ip === ip) ?? null;
}

function connectedTo(device: Device, ifs: L3If[], ip: number): boolean {
  return ifs.some((l) => l.device.path === device.path && inSubnet(ip, l.cidr));
}

/** Every neighbour statement, checked against the device at the other end. */
export function bgpSessions(ifs: L3If[], devices: Device[], tables: Map<string, Route[]>): BgpSession[] {
  const out: BgpSession[] = [];
  for (const d of devices) {
    const cfg = d.routing.bgp;
    if (!cfg) continue;
    for (const n of cfg.neighbours) {
      const ip = ipToInt(n.ip);
      const problems: BgpSession["problems"] = [];
      if (ip === null) {
        out.push({ from: d, neighbour: n, peer: null, ibgp: false, up: false, problems: [{ code: "bgp-neighbour-invalid", severity: "warn", text: `"${n.ip}" isn't an address` }] });
        continue;
      }
      const ibgp = n.remoteAs !== null && n.remoteAs === cfg.as;
      const owner = ownerOf(ifs, ip);
      const peer = owner?.device ?? null;
      if (peer && peer.path === d.path) {
        problems.push({ code: "bgp-neighbour-self", severity: "error", text: `${n.ip} is its own address` });
      } else if (peer) {
        const pc = peer.routing.bgp;
        if (!pc) problems.push({ code: "bgp-peer-no-bgp", severity: "warn", text: `${peer.title} has no BGP recorded` });
        else {
          if (n.remoteAs !== null && pc.as !== null && pc.as !== n.remoteAs) {
            problems.push({ code: "bgp-remote-as-mismatch", severity: "error", text: `it says remote AS ${n.remoteAs}, but ${peer.title} is AS ${pc.as}` });
          }
          const back = pc.neighbours.find((m) => {
            const mip = ipToInt(m.ip);
            return mip !== null && ifs.some((l) => l.device.path === d.path && l.ip === mip);
          });
          if (!back) problems.push({ code: "bgp-one-sided", severity: "warn", text: `${peer.title} has no neighbour statement back to ${d.title}` });
          const ra = effectiveRouterId(d, cfg.routerId).id;
          const rb = effectiveRouterId(peer, pc.routerId).id;
          if (ra && ra === rb) problems.push({ code: "bgp-router-id-duplicate", severity: "error", text: `both use router ID ${ra}` });
        }
      } else if (ibgp) {
        problems.push({ code: "bgp-ibgp-unknown-peer", severity: "warn", text: `it's an iBGP neighbour (same AS), but no device here has ${n.ip}` });
      }
      const direct = connectedTo(d, ifs, ip);
      if (!ibgp && !direct && !n.multihop) {
        problems.push({ code: "bgp-ebgp-not-connected", severity: "warn", text: `${n.ip} isn't on a network ${d.title} is connected to, and eBGP expects its neighbour one hop away; set ebgp-multihop or peer on the connected address` });
      } else if (!direct && !lookup(tables.get(d.path) ?? [], ip)) {
        problems.push({ code: "bgp-peer-unreachable", severity: "error", text: `${d.title} has no route to ${n.ip}, so the TCP session can't open` });
      }
      out.push({ from: d, neighbour: n, peer, ibgp, up: !problems.some((p) => p.severity === "error" || p.code === "bgp-ebgp-not-connected" || p.code === "bgp-one-sided" || p.code === "bgp-peer-no-bgp"), problems });
    }
  }
  return out;
}

// ── Routing tables ───────────────────────────────────────────────────────────────────────────────

export type RouteSource = "connected" | "static" | "ospf" | "eigrp" | "eigrp-ex" | "ebgp" | "ibgp";

export interface Route {
  prefix: Cidr;
  source: RouteSource;
  /** Administrative distance. */
  ad: number;
  /** Hops for the dynamic protocols, AS-path length for BGP; 0 for connected and static. */
  metric: number;
  /** Next hop, or null when directly connected. */
  via: number | null;
  /** Who owns the next hop, when documented. */
  viaTitle: string | null;
  /** Where a learned route started. */
  origin: string | null;
  /** For a static route that only resolves through another route. */
  recursive?: boolean;
}

/** The IOS letter for a route source, as in `show ip route`. */
export const ROUTE_CODE: Record<RouteSource, string> = { connected: "C", static: "S", ospf: "O", eigrp: "D", "eigrp-ex": "D EX", ebgp: "B", ibgp: "B" };

export function lookup(table: Route[], ip: number): Route | null {
  let best: Route | null = null;
  for (const r of table) {
    if (!inSubnet(ip, r.prefix)) continue;
    if (!best || r.prefix.prefix > best.prefix.prefix) best = r;
  }
  return best;
}

const key = (c: Cidr): string => `${c.network}/${c.prefix}`;

/** One route per prefix: lowest distance, then lowest metric. Returns whether it changed anything. */
function offer(table: Map<string, Route>, r: Route): boolean {
  const k = key(r.prefix);
  const cur = table.get(k);
  if (cur && (cur.ad < r.ad || (cur.ad === r.ad && cur.metric <= r.metric))) return false;
  table.set(k, r);
  return true;
}

export interface Analysis {
  ifs: L3If[];
  /** Routers simulated: those with routing recorded. */
  routers: Device[];
  adjacencies: Adjacency[];
  sessions: BgpSession[];
  /** Per device path, sorted by prefix. */
  tables: Map<string, Route[]>;
  /** Static routes that didn't make it into the table, and why. */
  rejected: { device: Device; route: StaticRoute; why: string }[];
}

const cache = new WeakMap<Network, Analysis>();

/** Runs the routing for a network once; the Health tab, the profile and the trace share the result. */
export function analyse(net: Network): Analysis {
  const cached = cache.get(net);
  if (cached) return cached;
  const result = simulate(net, net.devices.filter((d) => d.status !== "retired"));
  cache.set(net, result);
  return result;
}

function simulate(net: Network, devices: Device[]): Analysis {
  const ifs = l3Ifaces(net, devices);
  const routers = devices.filter((d) => hasRouting(d.routing));
  const titleAt = (ip: number): string | null => ownerOf(ifs, ip)?.device.title ?? null;
  const tables = new Map<string, Map<string, Route>>();
  const rejected: Analysis["rejected"] = [];

  for (const d of routers) {
    const t = new Map<string, Route>();
    for (const l of ifs.filter((x) => x.device.path === d.path)) {
      offer(t, { prefix: l.cidr, source: "connected", ad: 0, metric: 0, via: null, viaTitle: null, origin: null });
    }
    tables.set(d.path, t);
  }
  // Statics in two passes, so one that resolves through another static still installs.
  for (let pass = 0; pass < 2; pass++) {
    for (const d of routers) {
      const t = tables.get(d.path) as Map<string, Route>;
      for (const r of d.routing.routes) {
        const to = prefixOf(r.to);
        const via = ipToInt(r.via);
        if (!to || via === null) {
          if (pass === 1) rejected.push({ device: d, route: r, why: !to ? `"${r.to}" isn't a network` : `"${r.via}" isn't an address` });
          continue;
        }
        if (ifs.some((l) => l.device.path === d.path && l.ip === via)) {
          if (pass === 1) rejected.push({ device: d, route: r, why: `the next hop ${r.via} is ${d.title}'s own address` });
          continue;
        }
        const direct = ifs.some((l) => l.device.path === d.path && inSubnet(via, l.cidr));
        const through = direct ? null : lookup([...t.values()].filter((x) => key(x.prefix) !== key(to)), via);
        if (!direct && !through) {
          if (pass === 1) rejected.push({ device: d, route: r, why: `nothing in its table reaches the next hop ${r.via}` });
          continue;
        }
        offer(t, { prefix: to, source: "static", ad: r.distance ?? AD.static, metric: 0, via, viaTitle: titleAt(via), origin: null, recursive: !direct });
      }
    }
  }

  const adj = adjacencies(ifs.filter((l) => routers.includes(l.device)));
  const up = (p: "ospf" | "eigrp") => adj.filter((a) => a.protocol === p && a.up);

  // What a router puts into a protocol: its networks, what it redistributes, and a default if asked.
  const originated = (d: Device, p: "ospf" | "eigrp" | "bgp"): { prefix: Cidr; ex: boolean }[] => {
    const t = tables.get(d.path) as Map<string, Route>;
    const out: { prefix: Cidr; ex: boolean }[] = [];
    if (p === "ospf" || p === "eigrp") {
      for (const l of ifs.filter((x) => x.device.path === d.path)) {
        if (p === "ospf" ? ospfOn(l) : eigrpOn(l)) out.push({ prefix: l.cidr, ex: false });
      }
    } else {
      for (const n of d.routing.bgp?.networks ?? []) {
        const c = prefixOf(n);
        if (c && t.has(key(c))) out.push({ prefix: c, ex: false });
      }
    }
    const cfg = d.routing[p];
    const redist = cfg?.redistribute ?? [];
    for (const r of t.values()) {
      const from: Redist = r.source === "eigrp-ex" ? "eigrp" : r.source === "ebgp" || r.source === "ibgp" ? "bgp" : r.source;
      if (from !== p && redist.includes(from)) out.push({ prefix: r.prefix, ex: true });
    }
    const wantsDefault = p === "ospf" ? d.routing.ospf?.defaultOriginate : p === "bgp" ? d.routing.bgp?.defaultOriginate : false;
    // OSPF only originates a default it has itself (without `always`); BGP's per-neighbour default-originate doesn't need one.
    if (wantsDefault && (p === "bgp" || t.has("0/0"))) out.push({ prefix: { network: 0, prefix: 0 }, ex: true });
    return out;
  };

  // IGP: shortest hop path over working adjacencies; the next hop is the first neighbour's address.
  const igp = (p: "ospf" | "eigrp"): boolean => {
    let changed = false;
    const edges = up(p);
    const members = routers.filter((d) => d.routing[p]);
    for (const src of members) {
      const firstHop = new Map<string, { via: L3If; hops: number }>();
      const queue: { path: string; via: L3If | null; hops: number }[] = [{ path: src.path, via: null, hops: 0 }];
      const seen = new Set([src.path]);
      while (queue.length) {
        const cur = queue.shift() as (typeof queue)[number];
        for (const e of edges) {
          const [here, there] = e.a.device.path === cur.path ? [e.a, e.b] : e.b.device.path === cur.path ? [e.b, e.a] : [null, null];
          if (!here || !there || seen.has(there.device.path)) continue;
          seen.add(there.device.path);
          const via = cur.via ?? there;
          firstHop.set(there.device.path, { via, hops: cur.hops + 1 });
          queue.push({ path: there.device.path, via, hops: cur.hops + 1 });
        }
      }
      const t = tables.get(src.path) as Map<string, Route>;
      for (const [path, hop] of firstHop) {
        const other = members.find((m) => m.path === path) as Device;
        for (const o of originated(other, p)) {
          const source: RouteSource = p === "eigrp" && o.ex ? "eigrp-ex" : p;
          if (offer(t, { prefix: o.prefix, source, ad: AD[source], metric: hop.hops, via: hop.via.ip, viaTitle: hop.via.device.title, origin: other.title })) changed = true;
        }
      }
    }
    return changed;
  };

  const plain = (): Map<string, Route[]> => new Map([...tables].map(([p, t]) => [p, [...t.values()]]));
  for (let i = 0; i < 8; i++) if (!(igp("ospf") || igp("eigrp"))) break;

  // BGP: path vector over working sessions, with AS-path loop prevention and iBGP split horizon.
  const sessions = bgpSessions(ifs, devices, plain());
  const live = sessions.filter((s) => s.up && s.peer && s.peer.routing.bgp && sessions.some((b) => b.from.path === s.peer?.path && b.peer?.path === s.from.path && b.up));
  type RibEntry = { prefix: Cidr; path: number[]; via: number | null; viaTitle: string | null; ibgp: boolean; origin: string };
  const rib = new Map<string, Map<string, RibEntry>>();
  const ribOf = (path: string): Map<string, RibEntry> => rib.get(path) ?? new Map<string, RibEntry>();
  for (let round = 0; round < 12; round++) {
    let changed = false;
    for (const d of routers.filter((x) => x.routing.bgp)) {
      const mine = ribOf(d.path);
      for (const o of originated(d, "bgp")) {
        if (!mine.has(key(o.prefix))) {
          mine.set(key(o.prefix), { prefix: o.prefix, path: [], via: null, viaTitle: null, ibgp: false, origin: d.title });
          changed = true;
        }
      }
      rib.set(d.path, mine);
    }
    for (const s of live) {
      const from = s.peer as Device; // advertises to s.from
      const to = s.from;
      const fromAs = from.routing.bgp?.as ?? null;
      const toAs = to.routing.bgp?.as ?? null;
      const via = ipToInt(s.neighbour.ip);
      for (const e of ribOf(from.path).values()) {
        if (s.ibgp && e.ibgp) continue; // learned from one iBGP peer isn't passed to another
        const path = s.ibgp ? e.path : [fromAs ?? -1, ...e.path];
        if (toAs !== null && path.includes(toAs)) continue;
        const target = ribOf(to.path);
        const cur = target.get(key(e.prefix));
        const better = !cur || (cur.path.length === 0 ? false : path.length < cur.path.length || (path.length === cur.path.length && cur.ibgp && !s.ibgp));
        if (better) {
          target.set(key(e.prefix), { prefix: e.prefix, path, via, viaTitle: from.title, ibgp: s.ibgp, origin: e.origin });
          rib.set(to.path, target);
          changed = true;
        }
      }
    }
    for (const d of routers) {
      const t = tables.get(d.path) as Map<string, Route>;
      for (const e of ribOf(d.path).values()) {
        if (e.via === null) continue;
        const source: RouteSource = e.ibgp ? "ibgp" : "ebgp";
        if (offer(t, { prefix: e.prefix, source, ad: AD[source], metric: e.path.length, via: e.via, viaTitle: e.viaTitle, origin: e.origin })) changed = true;
      }
    }
    // Redistributing BGP into an IGP can carry what it learned further.
    if (igp("ospf") || igp("eigrp")) changed = true;
    if (!changed) break;
  }

  const sorted = new Map<string, Route[]>();
  for (const [p, t] of tables) sorted.set(p, [...t.values()].sort((a, b) => a.prefix.network - b.prefix.network || a.prefix.prefix - b.prefix.prefix));
  return { ifs, routers, adjacencies: adj, sessions, tables: sorted, rejected };
}

// ── Tracing traffic ──────────────────────────────────────────────────────────────────────────────

export interface Hop {
  device: Device;
  route: Route | null;
  text: string;
}

export type TraceEnd = "delivered" | "leaves" | "unknown" | "no-route" | "loop";

export interface Trace {
  hops: Hop[];
  end: TraceEnd;
  /** Where it ended, for "no route" and "loop". */
  at: Device | null;
  text: string;
  /** The same as a clause, for "…, but <why>". */
  why: string;
}

function describeRoute(r: Route): string {
  const pfx = formatCidr(r.prefix);
  if (r.source === "connected") return `C ${pfx} is connected`;
  const via = `${intToIp(r.via as number)}${r.viaTitle ? ` (${r.viaTitle})` : ""}`;
  return `${ROUTE_CODE[r.source]} ${pfx} [${r.ad}/${r.metric}] via ${via}`;
}

/** Follows the tables hop by hop from a router towards an address. */
export function trace(a: Analysis, start: Device, dest: number): Trace {
  const hops: Hop[] = [];
  const seen = new Set<string>();
  let cur: Device | null = start;
  while (cur) {
    if (seen.has(cur.path)) return { hops, end: "loop", at: cur, text: `It loops back to ${cur.title}: the routers point at each other.`, why: `the routers send it round in a loop back to ${cur.title}` };
    seen.add(cur.path);
    const table = a.tables.get(cur.path);
    if (!table) {
      const direct = a.ifs.some((l) => l.device.path === (cur as Device).path && inSubnet(dest, l.cidr));
      hops.push({ device: cur, route: null, text: direct ? `${cur.title}: connected` : `${cur.title}: no routing recorded` });
      return direct
        ? { hops, end: "delivered", at: cur, text: `Delivered by ${cur.title}.`, why: "" }
        : { hops, end: "unknown", at: cur, text: `${cur.title} has no routing recorded, so the rest can't be told.`, why: "" };
    }
    const r = lookup(table, dest);
    if (!r) {
      hops.push({ device: cur, route: null, text: `${cur.title}: no route to ${intToIp(dest)}` });
      return { hops, end: "no-route", at: cur, text: `${cur.title} has no route to ${intToIp(dest)}, so the traffic is dropped there.`, why: `${cur.title} has no route to ${intToIp(dest)}, so it's dropped there` };
    }
    hops.push({ device: cur, route: r, text: `${cur.title}: ${describeRoute(r)}` });
    if (r.via === null) return { hops, end: "delivered", at: cur, text: `Delivered by ${cur.title}.`, why: "" };
    const next = ownerOf(a.ifs, r.via);
    if (!next) {
      const how = r.prefix.prefix === 0 ? "its default route" : `its route to ${formatCidr(r.prefix)}`;
      return { hops, end: "leaves", at: cur, text: `It leaves ${cur.title} through ${intToIp(r.via)}, which isn't documented here (the ISP, or another network).`, why: `${cur.title} has no route to it and sends it out ${how} to ${intToIp(r.via)}` };
    }
    cur = next.device;
  }
  return { hops, end: "unknown", at: null, text: "", why: "" };
}

/** A representative address to aim at: the first host of a segment, or a public address for the internet. */
export function targetAddress(segment: Segment | null): number | null {
  if (!segment) return ipToInt("8.8.8.8");
  if (!segment.cidr) return null;
  return segment.cidr.prefix >= 31 ? segment.cidr.network : (segment.cidr.network + 1) >>> 0;
}

/** Masks a prefix for display. */
export function maskText(prefix: number): string {
  return intToIp(maskOf(prefix));
}

// ── Writing back ─────────────────────────────────────────────────────────────────────────────────

type Fm = Record<string, unknown>;

/** The frontmatter for each key; null means remove it. */
export function routingToFrontmatter(r: Routing): { routes: Fm[] | null; ospf: Fm | null; eigrp: Fm | null; bgp: Fm | null } {
  const routes = r.routes
    .filter((x) => x.to.trim() && x.via.trim())
    .map((x) => {
      const o: Fm = { to: x.to.trim(), via: x.via.trim() };
      if (x.distance !== null) o.distance = x.distance;
      if (x.label) o.label = x.label;
      return o;
    });
  const redist = (list: Redist[], o: Fm) => {
    if (list.length) o.redistribute = [...list];
  };
  let ospf: Fm | null = null;
  if (r.ospf) {
    const c = r.ospf;
    ospf = {};
    if (c.process !== null) ospf.process = c.process;
    if (c.routerId) ospf.router_id = c.routerId;
    if (c.defaultOriginate) ospf.default_originate = true;
    redist(c.redistribute, ospf);
    const nets = c.networks
      .filter((n) => n.network.trim())
      .map((n) => {
        const o: Fm = { network: n.network.trim() };
        if (n.area !== null) o.area = n.area;
        if (n.passive) o.passive = true;
        if (n.hello !== null) o.hello = n.hello;
        if (n.dead !== null) o.dead = n.dead;
        if (n.type) o.type = n.type;
        return o;
      });
    if (nets.length) ospf.networks = nets;
  }
  let eigrp: Fm | null = null;
  if (r.eigrp) {
    const c = r.eigrp;
    eigrp = {};
    if (c.as !== null) eigrp.as = c.as;
    if (c.routerId) eigrp.router_id = c.routerId;
    redist(c.redistribute, eigrp);
    const nets = c.networks.filter((n) => n.network.trim()).map((n) => (n.passive ? { network: n.network.trim(), passive: true } : { network: n.network.trim() }));
    if (nets.length) eigrp.networks = nets;
  }
  let bgp: Fm | null = null;
  if (r.bgp) {
    const c = r.bgp;
    bgp = {};
    if (c.as !== null) bgp.as = c.as;
    if (c.routerId) bgp.router_id = c.routerId;
    if (c.defaultOriginate) bgp.default_originate = true;
    redist(c.redistribute, bgp);
    const nets = c.networks.map((n) => n.trim()).filter(Boolean);
    if (nets.length) bgp.networks = nets;
    const peers = c.neighbours
      .filter((n) => n.ip.trim())
      .map((n) => {
        const o: Fm = { ip: n.ip.trim() };
        if (n.remoteAs !== null) o.remote_as = n.remoteAs;
        if (n.description) o.description = n.description;
        if (n.multihop) o.multihop = true;
        return o;
      });
    if (peers.length) bgp.neighbours = peers;
  }
  return { routes: routes.length ? routes : null, ospf, eigrp, bgp };
}

/** One line for the profile chip: what runs here. */
export function describeRouting(r: Routing): string {
  const parts: string[] = [];
  if (r.ospf) {
    const areas = [...new Set(r.ospf.networks.map((n) => n.area).filter((a): a is number => a !== null))];
    parts.push(`OSPF${areas.length ? ` area ${areas.join(", ")}` : ""}`);
  }
  if (r.eigrp) parts.push(`EIGRP${r.eigrp.as !== null ? ` ${r.eigrp.as}` : ""}`);
  if (r.bgp) parts.push(`BGP${r.bgp.as !== null ? ` AS ${r.bgp.as}` : ""}`);
  if (r.routes.length) parts.push(`${r.routes.length} static`);
  return parts.join(" · ");
}
