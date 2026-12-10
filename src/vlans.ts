// VLANs across links: whether the two ends of a cable agree, and whether each device's VLAN gets
// all the way to its gateway. Pure.
//
// Only what's recorded is judged. A port with no configuration might be anything, so it never
// blocks a VLAN here; one recorded end that refuses it is enough to say the VLAN stops there.

import { FhrpGroup } from "./fhrp";
import { hostsOthers, DeviceType } from "./deviceTypes";
import { ipToInt } from "./ip";
import { externalPaths, Network, ParentLink, parentLinks, segmentLabel } from "./network";
import { resolvePort, ResolvedPort } from "./ports";
import type { Device, Issue, Segment } from "./types";

/** Whether a port passes a VLAN: true, false, or null when its configuration isn't recorded. */
export function carries(p: ResolvedPort, vlan: number): boolean | null {
  if (p.mode === null) return null;
  if (p.mode === "access") return p.vlan === null ? null : p.vlan === vlan;
  if ((p.vlan ?? 1) === vlan) return true; // native
  return p.allowed.length === 0 || p.allowed.includes(vlan);
}

/** Why a port refuses a VLAN, in a few words. */
export function refusal(p: ResolvedPort): string {
  return p.mode === "access" ? `an access port in VLAN ${p.vlan}` : `a trunk that doesn't allow it${p.allowed.length ? ` (allowed ${p.allowed.join(", ")})` : ""}`;
}

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Disagreements between the two ends of one cable. */
export function linkVlanIssues(link: ParentLink): Issue[] {
  const { device, parent } = link;
  if (!parent || link.port === null || link.localPort === null) return [];
  const far = resolvePort(parent, link.port);
  const near = resolvePort(device, link.localPort);
  if (far.mode === null || near.mode === null) return [];
  const where = `${device.title} port ${link.localPort} ⇄ ${parent.title} port ${link.port}`;
  const out: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, message: string) => out.push({ code, severity, message, path: device.path, otherPath: parent.path });
  if (far.mode !== near.mode) {
    const [trunk, access] = far.mode === "trunk" ? [far, near] : [near, far];
    add("error", "link-mode-mismatch", `${where}: one end is a trunk and the other an access port, so only untagged frames get through, and they land in VLAN ${trunk.vlan ?? 1} at one end and VLAN ${access.vlan ?? "?"} at the other.`);
  } else if (far.mode === "trunk") {
    if ((far.vlan ?? 1) !== (near.vlan ?? 1)) {
      add("warn", "link-native-mismatch", `${where}: the native VLANs differ (${near.vlan ?? 1} and ${far.vlan ?? 1}), so untagged traffic crosses from one VLAN into the other. CDP reports this as a native VLAN mismatch.`);
    }
    if (!sameSet(far.allowed, near.allowed)) {
      const only = (x: number[], y: number[]) => (y.length === 0 ? [] : x.length === 0 ? null : x.filter((v) => !y.includes(v)));
      const a = only(near.allowed, far.allowed);
      const b = only(far.allowed, near.allowed);
      const parts = [
        a === null ? `${device.title} allows every VLAN but ${parent.title} only ${far.allowed.join(", ")}` : a.length ? `${device.title} allows ${a.join(", ")} that ${parent.title} doesn't` : null,
        b === null ? `${parent.title} allows every VLAN but ${device.title} only ${near.allowed.join(", ")}` : b.length ? `${parent.title} allows ${b.join(", ")} that ${device.title} doesn't` : null,
      ].filter(Boolean);
      if (parts.length) add("info", "link-allowed-mismatch", `${where}: the allowed VLANs differ (${parts.join("; ")}), so those stop at this link.`);
    }
  } else if (far.vlan !== null && near.vlan !== null && far.vlan !== near.vlan) {
    add("warn", "link-access-mismatch", `${where}: both are access ports but in different VLANs (${near.vlan} and ${far.vlan}), which joins the two into one broadcast domain.`);
  }
  return out;
}

interface Edge {
  link: ParentLink;
}

/** The links between two devices in the uplink tree, or null if they aren't joined. */
function pathBetween(from: string, to: string, up: Map<string, ParentLink>): Edge[] | null {
  const chain = (start: string): string[] => {
    const out = [start];
    for (let cur = up.get(start)?.parent?.path; cur && out.length < 64; cur = up.get(cur)?.parent?.path) out.push(cur);
    return out;
  };
  const a = chain(from);
  const b = chain(to);
  const meet = a.find((p) => b.includes(p));
  if (!meet) return null;
  const edges: Edge[] = [];
  for (const p of a.slice(0, a.indexOf(meet))) edges.push({ link: up.get(p) as ParentLink });
  for (const p of b.slice(0, b.indexOf(meet))) edges.push({ link: up.get(p) as ParentLink });
  return edges;
}

/**
 * Every device on a tagged VLAN, followed to its gateway: each link on the way has to carry that
 * VLAN. Without a known gateway, only the device's own port is checked.
 */
export function vlanPathIssues(net: Network, devices: Device[], groups: FhrpGroup[], types: DeviceType[]): Issue[] {
  const links = parentLinks(devices, externalPaths(net));
  const up = new Map(links.filter((l) => l.parent).map((l) => [l.device.path, l]));
  const found = new Map<string, { severity: Issue["severity"]; code: string; who: Device[]; text: (who: string, many: boolean) => string; path: string; other: string | null }>();

  const gatewaysOf = (s: Segment): Device[] => {
    if (!s.gateway) return [];
    const gw = ipToInt(s.gateway);
    const owner = net.placements.find((p) => p.ipInt === gw && devices.includes(p.device));
    if (owner) return [owner.device];
    return groups.filter((g) => g.vip === s.gateway).flatMap((g) => g.members.map((m) => m.device));
  };

  for (const p of net.placements) {
    const d = p.device;
    const s = p.segment;
    if (!devices.includes(d) || !s || s.vlanId === null) continue;
    const v = s.vlanId;
    const gws = gatewaysOf(s).filter((g) => g.path !== d.path);
    const paths: { to: Device | null; edges: Edge[] }[] = gws.length
      ? gws.map((g) => ({ to: g, edges: pathBetween(d.path, g.path, up) ?? [] }))
      : up.has(d.path)
        ? [{ to: null, edges: [{ link: up.get(d.path) as ParentLink }] }]
        : [];
    for (const { to, edges } of paths) {
      for (const { link } of edges) {
        const parent = link.parent as Device;
        const ends: { dev: Device; port: number | null }[] = [
          { dev: parent, port: link.port },
          { dev: link.device, port: link.localPort },
        ];
        for (const end of ends) {
          if (end.port === null) continue;
          const rp = resolvePort(end.dev, end.port);
          // A host's own NIC that's an end device isn't a switch port; only switch-side config decides.
          if (end.dev === d && !hostsOthers(d.type, types)) continue;
          if (rp.shutdown || carries(rp, v) !== false) continue;
          const k = `${v}|${end.dev.path}#${end.port}|${to?.path ?? ""}`;
          const firstHop = link.device === d && end.dev === parent;
          const where = `${end.dev.title} port ${end.port}, ${refusal(rp)}`;
          const goal = to ? `can't reach ${to.title}, the gateway` : `can't reach the rest of VLAN ${v}`;
          const cur = found.get(k);
          if (cur) {
            if (!cur.who.includes(d)) cur.who.push(d);
            continue;
          }
          found.set(k, {
            severity: "error",
            code: "vlan-not-carried",
            who: [d],
            path: d.path,
            other: end.dev.path,
            text: (who, many) =>
              firstHop && !many
                ? `${who} is on ${segmentLabel(s)} but plugs into ${where}, so it ${goal}.`
                : `${segmentLabel(s)} stops at ${end.dev.title} port ${end.port}, ${refusal(rp)}, so ${who} ${goal}.`,
          });
        }
      }
    }
  }
  return [...found.values()].map((f) => {
    const names = f.who.map((d) => d.title);
    const who = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
    return { code: f.code, severity: f.severity, message: f.text(who, names.length > 1), path: f.path, otherPath: f.other };
  });
}

/** Access, native and allowed VLANs on ports that no segment note defines. */
export function undefinedVlanIssues(net: Network, devices: Device[]): Issue[] {
  if (!net.segments.some((s) => s.vlanId !== null)) return [];
  const known = new Set(net.segments.map((s) => s.vlanId).filter((v): v is number => v !== null));
  const out: Issue[] = [];
  for (const d of devices) {
    const missing = new Map<number, number[]>();
    for (const c of d.portConfig) {
      const used = [...(c.mode === "access" && c.vlan !== null ? [c.vlan] : []), ...(c.mode === "trunk" ? c.allowed : [])];
      for (const v of used) if (!known.has(v)) missing.set(v, [...(missing.get(v) ?? []), c.port]);
    }
    for (const [v, ports] of missing) {
      out.push({ code: "port-vlan-undefined", severity: "info", message: `${d.title} uses VLAN ${v} on port${ports.length > 1 ? "s" : ""} ${ports.join(", ")}, but no segment note defines VLAN ${v}.`, path: d.path });
    }
  }
  return out;
}
