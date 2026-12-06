// Devices from a pasted scan or lease list: dnsmasq leases, ISC dhcpd lease blocks, nmap's normal
// and grepable output, or a router's DHCP client table copied out of its web page. Each host found is
// matched against the notes (MAC first, then address) and the new ones are proposed as notes.
// Documentation only: the plugin never runs a scan itself. Pure, no Obsidian imports.

import { compareIps, normaliseMac } from "./ip";
import { Network } from "./network";
import { Device } from "./types";

export interface ScannedHost {
  ip: string | null;
  mac: string | null;
  hostname: string | null;
  /** The NIC maker nmap names after a MAC, a hint to what the device is. */
  vendor: string | null;
  /** Where it came from: a lease means DHCP handed the address out. */
  source: "lease" | "nmap" | "table";
}

const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;
const MAC = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/i;
const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

const cleanName = (s: string | null | undefined): string | null => {
  const t = (s ?? "").replace(/^["']|["']$/g, "").trim();
  return t && t !== "*" && t !== "-" && !IPV4.test(t) && !MAC.test(t) ? t : null;
};

/** Reads every host the text describes, merged so one host appears once. */
export function parseScan(text: string): ScannedHost[] {
  const hosts: ScannedHost[] = [];
  const lines = text.split(/\r?\n/);

  // ISC dhcpd: `lease 192.168.0.5 { … hardware ethernet aa:…; client-hostname "x"; }`
  const leaseBlocks = [...text.matchAll(/lease\s+(\S+)\s*\{([\s\S]*?)\}/g)];
  if (leaseBlocks.length) {
    for (const [, ip, body] of leaseBlocks) {
      const mac = /hardware\s+ethernet\s+([0-9a-f:]+)/i.exec(body)?.[1] ?? null;
      const name = /client-hostname\s+"([^"]*)"/i.exec(body)?.[1] ?? null;
      hosts.push({ ip: IPV4.test(ip) ? ip : null, mac: mac ? normaliseMac(mac) : null, hostname: cleanName(name), vendor: null, source: "lease" });
    }
    return merge(hosts);
  }

  // nmap normal output: a report line, then (on the local segment) a MAC line.
  if (lines.some((l) => /^Nmap scan report for /i.test(l))) {
    let cur: ScannedHost | null = null;
    for (const line of lines) {
      const report = /^Nmap scan report for (?:(\S+) \(([\d.]+)\)|([\d.]+))/i.exec(line);
      if (report) {
        cur = { ip: report[2] ?? report[3] ?? null, mac: null, hostname: cleanName(report[1]), vendor: null, source: "nmap" };
        hosts.push(cur);
        continue;
      }
      const mac = /^MAC Address:\s*([0-9A-F:]{17})(?:\s*\((.*)\))?/i.exec(line);
      if (mac && cur) {
        cur.mac = normaliseMac(mac[1]);
        cur.vendor = mac[2] && mac[2] !== "Unknown" ? mac[2] : null;
      }
    }
    return merge(hosts);
  }

  // nmap grepable: `Host: 192.168.0.5 (name)	Status: Up`
  if (lines.some((l) => /^Host:\s/.test(l))) {
    for (const line of lines) {
      const m = /^Host:\s+([\d.]+)\s+\(([^)]*)\)/.exec(line);
      if (m) hosts.push({ ip: m[1], mac: null, hostname: cleanName(m[2]), vendor: null, source: "nmap" });
    }
    return merge(hosts);
  }

  // dnsmasq leases (`expiry mac ip name client-id`), or any table with an address on each row.
  for (const line of lines) {
    const ip = IPV4.exec(line)?.[0] ?? null;
    const macText = MAC.exec(line)?.[0] ?? null;
    if (!ip && !macText) continue;
    const parts = line.trim().split(/\s+|\t|,|;|\|/).filter(Boolean);
    const lease = /^\d{9,}$/.test(parts[0] ?? "") && parts.length >= 4;
    let name: string | null = null;
    if (lease) name = cleanName(parts[3]);
    else {
      // The first word that is neither an address nor a MAC nor a number reads as the name.
      name = cleanName(parts.find((p) => NAME.test(p) && !IPV4.test(p) && !MAC.test(p) && !/^\d+$/.test(p) && !/^(?:static|dhcp|dynamic|wired|wireless|online|offline|ethernet|wifi|lan|wan|yes|no)$/i.test(p)) ?? null);
    }
    hosts.push({ ip, mac: macText ? normaliseMac(macText) : null, hostname: name, vendor: null, source: lease ? "lease" : "table" });
  }
  return merge(hosts);
}

/** One entry per host: rows sharing a MAC, or an address with no MAC, are folded together. */
function merge(hosts: ScannedHost[]): ScannedHost[] {
  const out: ScannedHost[] = [];
  for (const h of hosts) {
    if (!h.ip && !h.mac) continue;
    const same = out.find((o) => (h.mac && o.mac === h.mac) || (h.ip && o.ip === h.ip && (!o.mac || !h.mac)));
    if (!same) {
      out.push({ ...h });
      continue;
    }
    same.ip ??= h.ip;
    same.mac ??= h.mac;
    same.hostname ??= h.hostname;
    same.vendor ??= h.vendor;
  }
  return out.sort((a, b) => (a.ip && b.ip ? compareIps(a.ip, b.ip) : a.ip ? -1 : b.ip ? 1 : 0));
}

export type ScanMatch =
  /** Not in the notes at all: proposed as a new device. */
  | { kind: "new"; host: ScannedHost }
  /** A device with this MAC (or this address, when no MAC was seen); `changed` lists what differs. */
  | { kind: "known"; host: ScannedHost; device: Device; changed: string[] };

/** Each scanned host against the network: matched by MAC first, then by address. */
export function matchScan(hosts: ScannedHost[], net: Network): ScanMatch[] {
  const macs = (d: Device) => d.ifaces.map((i) => (i.mac ? normaliseMac(i.mac) : null)).filter((m): m is string => !!m);
  return hosts.map((host): ScanMatch => {
    const byMac = host.mac ? net.devices.find((d) => macs(d).includes(host.mac as string)) : undefined;
    const byIp = !byMac && host.ip ? net.devices.find((d) => d.ifaces.some((i) => i.ip === host.ip)) : undefined;
    const device = byMac ?? byIp;
    if (!device) return { kind: "new", host };
    const changed: string[] = [];
    if (host.ip && !device.ifaces.some((i) => i.ip === host.ip)) {
      const was = device.ifaces.find((i) => i.ip)?.ip;
      changed.push(was ? `address ${was} → ${host.ip}` : `address now ${host.ip}`);
    }
    if (host.mac && byIp && !macs(device).includes(host.mac)) changed.push(macs(device).length ? `a different MAC (${host.mac})` : `MAC ${host.mac}`);
    return { kind: "known", host, device, changed };
  });
}

/** A title for a new device's note: its hostname, else its vendor and the last octet, else the address. */
export function proposedTitle(host: ScannedHost): string {
  if (host.hostname) return host.hostname.replace(/\.(?:lan|local|home|home\.arpa|localdomain)$/i, "");
  const tail = host.ip ? host.ip.split(".").pop() : host.mac?.slice(-5).replace(":", "");
  if (host.vendor) return `${host.vendor.split(/[\s,]+/)[0]} ${tail}`;
  return host.ip ? `Device ${host.ip}` : `Device ${host.mac}`;
}

/** A first guess at the type from the name or vendor, or "" to let the type fall back. */
export function guessType(host: ScannedHost): string {
  const t = `${host.hostname ?? ""} ${host.vendor ?? ""}`.toLowerCase();
  const rules: [RegExp, string][] = [
    [/iphone|android|pixel|galaxy|phone/, "phone"],
    [/ipad|tablet/, "tablet"],
    [/macbook|laptop|thinkpad|framework/, "laptop"],
    [/printer|epson|brother|hp ?inc|canon/, "printer"],
    [/raspberry|\bpi\b/, "sbc"],
    [/\bnas\b|synology|qnap/, "nas"],
    [/server/, "server"],
    [/playstation|xbox|nintendo/, "console"],
    [/tv|roku|chromecast|firestick|sonos/, "tv"],
    [/switch|zyxel|netgear gs|tp-?link sg/, "l2-switch"],
    [/\bap\b|access point|unifi|ubiquiti/, "ap"],
    [/router|gateway|sky hub/, "router"],
    [/camera|cam\b|ring|nest/, "camera"],
  ];
  return rules.find(([re]) => re.test(t))?.[1] ?? "";
}

