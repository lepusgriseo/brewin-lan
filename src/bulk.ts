// Moving several devices at once: to a segment (VLAN tag, and a new address where the old one
// doesn't fit, each a different one), or onto another uplink (the port at the far end is cleared,
// since it was a port on the old one). Pure: plans the change; the view makes it through the store.

import { inSubnet, ipToInt, nextFreeIp } from "./ip";
import { Network, resolveDevice, usedIn } from "./network";
import { Device, IpRange, Segment } from "./types";

export interface SegmentMove {
  device: Device;
  vlan: number | null;
  /** The new address as `ip/prefix`, or null to keep the one it has. */
  address: string | null;
  /** Why it can't move, if it can't. */
  problem: string | null;
}

export function planSegmentMove(net: Network, devices: Device[], segment: Segment): SegmentMove[] {
  const used = usedIn(net, segment);
  const gateway = segment.gateway === null ? null : ipToInt(segment.gateway);
  if (gateway !== null) used.push(gateway);
  return devices.map((device) => {
    const iface = device.ifaces[0];
    const ip = iface?.ip ? ipToInt(iface.ip) : null;
    if (!segment.cidr) return { device, vlan: segment.vlanId, address: null, problem: null };
    if (ip !== null && inSubnet(ip, segment.cidr)) return { device, vlan: segment.vlanId, address: null, problem: null };
    // A DHCP client may take an address from the pool; anything else is kept out of it.
    const avoid: IpRange[] = [...segment.reserved];
    if (iface?.assign !== "dhcp" && segment.pool) avoid.push(segment.pool);
    const free = nextFreeIp(segment.cidr, { used, avoid });
    if (free === null) return { device, vlan: segment.vlanId, address: null, problem: "no free address left there" };
    const n = ipToInt(free);
    if (n !== null) used.push(n);
    return { device, vlan: segment.vlanId, address: `${free}/${segment.cidr.prefix}`, problem: null };
  });
}

export interface UplinkMove {
  device: Device;
  problem: string | null;
}

/** Hanging each device off `host`; a device the host itself hangs off would make a loop, so it stays. */
export function planUplinkMove(net: Network, devices: Device[], host: Device): UplinkMove[] {
  const above = new Set<string>();
  for (let at: Device | null = host; at && !above.has(at.path); at = resolveDevice(at.uplink, net.devices)) above.add(at.path);
  return devices.map((device) => ({
    device,
    problem: device.path === host.path ? "can't hang off itself" : above.has(device.path) ? `${host.title} hangs off it` : null,
  }));
}
