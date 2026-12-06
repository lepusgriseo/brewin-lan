// What the New device window offers: the switches, routers and APs a new device could hang off,
// best first, and which of their ports are still free. Pure, no Obsidian imports.

import { DeviceType, hostsOthers } from "./deviceTypes";
import { devicesOn, Network, segmentKey } from "./network";
import { portNumbers } from "./ports";
import { Device, Segment } from "./types";

const same = (a: string | null, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

/** Port → who uses it on `host`: what plugs into it, and the port it uses to reach its own uplink. */
export function portUse(net: Network, host: Device): Map<number, string[]> {
  const use = new Map<number, string[]>();
  const claim = (p: number, who: string) => use.set(p, [...(use.get(p) ?? []), who]);
  for (const d of net.devices) if (same(d.uplink, host.title) && d.uplinkPort !== null) claim(d.uplinkPort, d.title);
  if (host.uplink && host.localPort !== null) claim(host.localPort, `↑ ${host.uplink}`);
  return use;
}

export function freePorts(net: Network, host: Device): number[] {
  const use = portUse(net, host);
  return portNumbers(host).filter((p) => !use.has(p));
}

export interface UplinkChoice {
  device: Device;
  /** Something on the chosen segment already hangs off it, or it has an address there. */
  onSegment: boolean;
  free: number[];
  /** Null when its port count isn't recorded. */
  total: number | null;
}

/**
 * Everything that can take a cable or a client, best first: hosts on the chosen segment, then those
 * with free ports, then the rest; by name within. Planned and retired kit is left out.
 */
export function uplinkChoices(net: Network, segment: Segment | null, types: DeviceType[], exclude: string | null = null): UplinkChoice[] {
  const onSeg = new Set<string>();
  if (segment) {
    const key = segmentKey(segment);
    for (const p of devicesOn(net, segment)) {
      onSeg.add(p.device.title.toLowerCase());
      if (p.device.uplink && p.segment && segmentKey(p.segment) === key) onSeg.add(p.device.uplink.toLowerCase());
    }
  }
  return net.devices
    .filter((d) => hostsOthers(d.type, types) && d.path !== exclude && d.status !== "retired" && d.status !== "planned")
    .map((d) => {
      const total = portNumbers(d).length || null;
      return { device: d, onSegment: onSeg.has(d.title.toLowerCase()), free: freePorts(net, d), total };
    })
    .sort(
      (a, b) =>
        Number(b.onSegment) - Number(a.onSegment) ||
        Number(b.free.length > 0 || b.total === null) - Number(a.free.length > 0 || a.total === null) ||
        a.device.title.localeCompare(b.device.title)
    );
}

/** "SW1 · on IoT · 3 of 8 ports free" */
export function choiceLabel(c: UplinkChoice): string {
  const parts = [c.device.title];
  if (c.onSegment) parts.push("on this segment");
  if (c.total !== null) parts.push(c.free.length ? `${c.free.length} of ${c.total} ports free` : "no free ports");
  return parts.join(" · ");
}
