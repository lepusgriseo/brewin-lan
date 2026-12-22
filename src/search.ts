// One search across the whole network: devices by name, hostname, address, MAC (typed any way),
// service, location or cable label; segments by name, CIDR or VLAN id; patch panels; and an
// address typed in full, which says who holds it, or which segment it's free in. Pure.

import { inSubnet, ipToInt } from "./ip";
import { inPool, isReserved, Network, segmentLabel } from "./network";
import { Device, Segment } from "./types";

export type Hit =
  | { kind: "device"; device: Device; field: string; match: string; score: number }
  | { kind: "segment"; segment: Segment; field: string; match: string; score: number }
  | { kind: "free"; ip: string; segment: Segment; inPool: boolean; score: number };

/** 3 exact, 2 starts with, 1 contains, 0 no match. */
function rank(value: string | null | undefined, q: string): number {
  if (!value) return 0;
  const v = value.toLowerCase();
  if (v === q) return 3;
  if (v.startsWith(q)) return 2;
  return v.includes(q) ? 1 : 0;
}

const hexOnly = (s: string) => s.toLowerCase().replace(/[^0-9a-f]/g, "");

export function searchNetwork(net: Network, query: string, limit = 30): Hit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: Hit[] = [];
  // A MAC can be typed with colons, dashes, dots or nothing; only worth comparing as hex when the
  // query is mostly hex digits, or "ab" would match every MAC.
  const qHex = hexOnly(q);
  const macQuery = qHex.length >= 4 && qHex.length >= q.replace(/[\s:.-]/g, "").length;

  for (const device of [...net.devices, ...net.panels]) {
    const fields: [string, string | null][] = [
      ["name", device.title],
      ["hostname", device.hostname],
      ...device.ifaces.map((i): [string, string | null] => ["address", i.ip]),
      ...device.services.map((s): [string, string | null] => ["service", s]),
      ["location", device.location],
      ["serial", device.serial],
      ["model", device.model],
      ["cable", device.cable],
      ["type", device.type],
    ];
    let best: { field: string; match: string; score: number } | null = null;
    for (const [field, value] of fields) {
      const r = rank(value, q);
      // Names first, then addresses, then the rest: on a tie of rank the earlier field wins.
      if (r && (!best || r * 10 > best.score)) best = { field, match: value as string, score: r * 10 };
    }
    if (macQuery) {
      for (const i of device.ifaces) {
        if (!i.mac) continue;
        const r = rank(hexOnly(i.mac), qHex);
        if (r && (!best || r * 10 > best.score)) best = { field: "MAC", match: i.mac, score: r * 10 };
      }
    }
    if (best) hits.push({ kind: "device", device, ...best, score: best.score + (best.field === "name" ? 2 : best.field === "address" || best.field === "MAC" ? 1 : 0) });
  }

  for (const segment of net.segments) {
    const fields: [string, string | null][] = [
      ["name", segment.title],
      ["CIDR", segment.cidrText],
      ["VLAN", segment.vlanId === null ? null : `vlan ${segment.vlanId}`],
      ["purpose", segment.purpose],
    ];
    let best: { field: string; match: string; score: number } | null = null;
    for (const [field, value] of fields) {
      const r = rank(value, q) || (field === "VLAN" && value && q === String(segment.vlanId) ? 3 : 0);
      if (r && (!best || r * 10 > best.score)) best = { field, match: value as string, score: r * 10 };
    }
    if (best) hits.push({ kind: "segment", segment, ...best, score: best.score + 1 });
  }

  // An address in full that nobody holds: say where it would go.
  const ip = ipToInt(q);
  if (ip !== null && !net.placements.some((p) => p.ipInt === ip)) {
    const segment = net.segments.filter((s) => s.cidr && inSubnet(ip, s.cidr)).sort((a, b) => (b.cidr?.prefix ?? 0) - (a.cidr?.prefix ?? 0))[0];
    if (segment) hits.push({ kind: "free", ip: q, segment, inPool: inPool(ip, segment) && !isReserved(ip, segment), score: 15 });
  }

  return hits
    .sort((a, b) => b.score - a.score || hitTitle(a).localeCompare(hitTitle(b), undefined, { numeric: true }))
    .slice(0, limit);
}

export function hitTitle(h: Hit): string {
  return h.kind === "device" ? h.device.title : h.kind === "segment" ? segmentLabel(h.segment) : h.ip;
}

/** The second line: what matched, or for a free address where it is. */
export function hitDetail(h: Hit): string {
  if (h.kind === "free") return `Free on ${segmentLabel(h.segment)}${h.inPool ? ", inside the DHCP pool" : ""}`;
  if (h.kind === "segment") return h.field === "name" ? h.segment.cidrText || "segment" : `${h.field}: ${h.match}`;
  const ip = h.device.ifaces.find((i) => i.ip)?.ip;
  return h.field === "name" ? [h.device.type, ip].filter(Boolean).join(" · ") : `${h.field}: ${h.match}`;
}

/** A hit and the network it's in. */
export interface SiteHit {
  hit: Hit;
  siteId: string;
  siteName: string;
  /** In the network being looked at. */
  here: boolean;
}

/**
 * The same search over every network. The one being looked at wins a tie, so with a single
 * network nothing changes; a hit elsewhere says which network it's in.
 */
export function searchSites(sites: { site: { id: string; name: string }; net: Network }[], currentId: string, query: string, limit = 30): SiteHit[] {
  const all: SiteHit[] = [];
  for (const s of sites) {
    const here = s.site.id === currentId;
    for (const hit of searchNetwork(s.net, query, limit)) all.push({ hit, siteId: s.site.id, siteName: s.site.name, here });
  }
  return all
    .sort((a, b) => b.hit.score + (b.here ? 0.5 : 0) - (a.hit.score + (a.here ? 0.5 : 0)) || hitTitle(a.hit).localeCompare(hitTitle(b.hit), undefined, { numeric: true }))
    .slice(0, limit);
}
