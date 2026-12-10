// Several networks in one vault. Pure — no Obsidian imports.
//
// A network is a folder. The settings name one devices folder and one segments folder; their
// parent is the main network (`Network/` for `Network/Devices` and `Network/Segments`). Any folder
// inside it with a devices or segments folder of its own is another network: `Network/Lab/Devices`
// makes `Network/Lab`. A note belongs to the nearest network folder above it, so a vault with one
// network reads exactly as before, and moving a note to another folder moves it to that network.
//
// The list of networks is read from the folders, not kept in the settings: settings are per
// device, and a network added on the laptop has to be there on the phone too.

import { cidrsOverlap, formatCidr } from "./ip";
import { CrossLink, Network, resolveUplink, segmentLabel, Site } from "./network";
import { Issue } from "./types";

export type { CrossLink, Site } from "./network";

export interface SiteLayout {
  devicesFolder: string;
  segmentsFolder: string;
  /** The main network's hub note, which new notes there point `up:` at, and its name. */
  hubNote: string;
}

export interface SiteNet {
  site: Site;
  net: Network;
}

const clean = (p: string): string => p.replace(/^\/+|\/+$/g, "");
const parentOf = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const inside = (path: string, folder: string): boolean => folder !== "" && (path === folder || path.startsWith(folder + "/"));

/** The folder the networks live in: the devices folder's parent. "" when it sits at the top of the vault. */
export function networksRoot(layout: SiteLayout): string {
  return parentOf(clean(layout.devicesFolder));
}

/**
 * Every network in the vault, the main one first. `folders` is every folder under the networks
 * root (deeper ones included); a folder is a network when it holds a folder named like the
 * settings' devices or segments folder.
 */
export function findSites(layout: SiteLayout, folders: string[]): Site[] {
  const devicesFolder = clean(layout.devicesFolder);
  const segmentsFolder = clean(layout.segmentsFolder);
  const root = networksRoot(layout);
  const main: Site = {
    id: root || devicesFolder,
    name: layout.hubNote.trim() || baseOf(root) || "Network",
    folder: root,
    devicesFolder,
    segmentsFolder,
    hub: layout.hubNote,
    main: true,
  };
  // With the devices folder at the top of the vault every folder would be a candidate; one network it is.
  if (!root) return [main];
  const devicesName = baseOf(devicesFolder);
  const segmentsName = baseOf(segmentsFolder);
  const found = new Map<string, Site>();
  for (const raw of folders) {
    const f = clean(raw);
    const name = baseOf(f);
    if (name !== devicesName && name !== segmentsName) continue;
    const folder = parentOf(f);
    if (folder === root || !inside(folder, root)) continue;
    // A folder inside the main network's own devices or segments folder is filing, not a network.
    if (inside(folder, devicesFolder) || inside(folder, segmentsFolder)) continue;
    if (found.has(folder)) continue;
    found.set(folder, {
      id: folder,
      name: baseOf(folder),
      folder,
      devicesFolder: `${folder}/${devicesName}`,
      segmentsFolder: `${folder}/${segmentsName}`,
      hub: `${folder}/${baseOf(folder)}`,
      main: false,
    });
  }
  const others = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder));
  return [main, ...others];
}

/** The network a note belongs to: the deepest network folder above it, else the main network. */
export function siteOf(path: string, sites: Site[]): Site {
  let best: Site | null = null;
  for (const site of sites) {
    if (site.main) continue;
    if (inside(path, site.folder) && (!best || site.folder.length > best.folder.length)) best = site;
  }
  return best ?? sites.find((s) => s.main) ?? sites[0];
}

/** Is the note in one of the networks' devices (or segments) folders? */
export function inSiteFolder(path: string, sites: Site[], which: "devicesFolder" | "segmentsFolder"): boolean {
  return sites.some((s) => inside(path, s[which]));
}

/**
 * Finds the uplinks that cross networks and records each on both ends. A device's uplink is looked
 * for in its own network first; only one that matches nothing there is looked for elsewhere, in the
 * order the networks are listed. Mutates `external` / `incoming` on each network, and returns them all.
 */
export function linkSites(sites: SiteNet[]): CrossLink[] {
  for (const s of sites) {
    s.net.external = [];
    s.net.incoming = [];
  }
  const links: CrossLink[] = [];
  for (const here of sites) {
    for (const device of here.net.devices) {
      if (!device.uplink) continue;
      if (resolveUplink(device, here.net.devices)) continue;
      for (const there of sites) {
        if (there === here) continue;
        const target = resolveUplink(device, there.net.devices);
        if (!target) continue;
        const link: CrossLink = {
          from: { siteId: here.site.id, siteName: here.site.name, device },
          to: { siteId: there.site.id, siteName: there.site.name, device: target },
          port: device.uplinkPort,
          localPort: device.localPort,
        };
        here.net.external.push(link);
        there.net.incoming.push(link);
        links.push(link);
        break;
      }
    }
  }
  return links;
}

/** A pair of networks joined by at least one link, with the links. */
export interface SitePair {
  a: string;
  b: string;
  links: CrossLink[];
}

export function sitePairs(links: CrossLink[]): SitePair[] {
  const byKey = new Map<string, SitePair>();
  for (const l of links) {
    const [a, b] = [l.from.siteId, l.to.siteId].sort();
    const key = `${a}\u0000${b}`;
    const pair = byKey.get(key) ?? { a, b, links: [] };
    pair.links.push(l);
    byKey.set(key, pair);
  }
  return [...byKey.values()];
}

/**
 * What can only be seen with the networks side by side, each issue filed under the network it's in
 * (one involving two networks is listed in both):
 *   - two linked networks using overlapping subnets: traffic between them can't be routed without NAT;
 *   - one MAC address in two networks: the same device documented twice, or a cloned MAC.
 * Subnets that overlap between networks that aren't linked are normal (every home uses 192.168.0.x)
 * and aren't reported.
 */
export function crossIssues(sites: SiteNet[], links: CrossLink[]): Map<string, Issue[]> {
  const out = new Map<string, Issue[]>(sites.map((s) => [s.site.id, []]));
  const add = (siteId: string, issue: Issue): void => {
    out.get(siteId)?.push(issue);
  };
  const byId = new Map(sites.map((s) => [s.site.id, s]));

  for (const pair of sitePairs(links)) {
    const a = byId.get(pair.a);
    const b = byId.get(pair.b);
    if (!a || !b) continue;
    for (const sa of a.net.segments) {
      for (const sb of b.net.segments) {
        if (!sa.cidr || !sb.cidr || !cidrsOverlap(sa.cidr, sb.cidr)) continue;
        const message = `${a.site.name}'s ${segmentLabel(sa)} (${formatCidr(sa.cidr)}) overlaps ${b.site.name}'s ${segmentLabel(sb)} (${formatCidr(sb.cidr)}), and the two networks are linked: traffic between them can't be routed without NAT.`;
        add(a.site.id, { code: "cross-overlap", severity: "warn", message, path: sa.path, otherPath: sb.path });
        add(b.site.id, { code: "cross-overlap", severity: "warn", message, path: sb.path, otherPath: sa.path });
      }
    }
  }

  const macs = new Map<string, { site: SiteNet; title: string; path: string }[]>();
  for (const s of sites) {
    for (const d of [...s.net.devices, ...s.net.panels]) {
      if (d.status === "retired") continue;
      for (const i of d.ifaces) {
        if (!i.mac) continue;
        const list = macs.get(i.mac) ?? [];
        if (!list.some((x) => x.path === d.path)) list.push({ site: s, title: d.title, path: d.path });
        macs.set(i.mac, list);
      }
    }
  }
  for (const [mac, holders] of macs) {
    const siteIds = new Set(holders.map((h) => h.site.site.id));
    if (siteIds.size < 2) continue;
    const where = holders.map((h) => `${h.title} (${h.site.site.name})`).join(" and ");
    for (const h of holders) {
      const other = holders.find((x) => x.site.site.id !== h.site.site.id);
      add(h.site.site.id, {
        code: "cross-mac",
        severity: "warn",
        message: `MAC ${mac} is on ${where}: one device documented in two networks, or a cloned MAC.`,
        path: h.path,
        otherPath: other?.path ?? null,
      });
    }
  }
  return out;
}

// ── The overview ─────────────────────────────────────────────────────────────

export interface OverviewNode {
  site: Site;
  devices: number;
  segments: string[];
  issues: number;
  x: number;
  y: number;
}

export interface OverviewEdge {
  a: string;
  b: string;
  /** "Cats → Router", one per link. */
  labels: string[];
}

export interface Overview {
  nodes: OverviewNode[];
  edges: OverviewEdge[];
  width: number;
  height: number;
}

export const OVERVIEW_BOX = { w: 230, h: 92 };

/**
 * Boxes for the networks and a line for each linked pair. Up to three sit in a row; more go round
 * a circle, so every pair has a clear straight line. Sized in diagram units; the view scales it.
 */
export function overviewLayout(sites: SiteNet[], links: CrossLink[], issueCount: (siteId: string) => number = () => 0): Overview {
  const n = sites.length;
  const { w, h } = OVERVIEW_BOX;
  const gap = 150;
  const nodes: OverviewNode[] = sites.map((s, i) => {
    let x: number;
    let y: number;
    if (n <= 3) {
      x = w / 2 + i * (w + gap);
      y = h / 2 + (n === 3 && i === 1 ? 140 : 0);
    } else {
      const r = Math.max(220, (n * (w + 40)) / (2 * Math.PI));
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
      x = r + w / 2 + r * Math.cos(angle);
      y = r + h / 2 + r * Math.sin(angle);
    }
    return {
      site: s.site,
      devices: s.net.devices.length,
      segments: s.net.segments.filter((g) => g.cidr).map((g) => g.cidrText),
      issues: issueCount(s.site.id),
      x,
      y,
    };
  });
  const edges: OverviewEdge[] = sitePairs(links).map((p) => ({
    a: p.a,
    b: p.b,
    labels: p.links.map((l) => `${l.from.device.title} → ${l.to.device.title}`),
  }));
  const width = Math.max(...nodes.map((nd) => nd.x + w / 2), w);
  const height = Math.max(...nodes.map((nd) => nd.y + h / 2), h);
  return { nodes, edges, width, height };
}

/** A network name for a new folder: trimmed, no path characters, not already taken. Null if fine. */
export function siteNameProblem(name: string, sites: Site[]): string | null {
  const n = name.trim();
  if (!n) return "Give the network a name.";
  if (/[\\/:*?"<>|#^[\]]/.test(n)) return "A network name can't hold / \\ : * ? \" < > | # ^ [ or ].";
  if (sites.some((s) => s.name.toLowerCase() === n.toLowerCase() || baseOf(s.folder).toLowerCase() === n.toLowerCase())) return `There's already a network called ${n}.`;
  return null;
}
