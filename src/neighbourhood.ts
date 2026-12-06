// One device's neighbourhood: the chain of uplinks above it to the top of the tree, and what plugs
// into it, `depth` levels down. A phone can't show a forty-device diagram legibly; this is the part
// that matters when you're stood in front of one box. Pure.

import { Network, resolveDevice } from "./network";

export function neighbourhood(net: Network, path: string, depth = 1): Set<string> {
  const keep = new Set<string>();
  const start = net.devices.find((d) => d.path === path);
  if (!start) return keep;
  keep.add(start.path);
  // Up: every uplink to the root. A loop in the notes stops at the first device seen twice.
  let at = start;
  for (;;) {
    const parent = resolveDevice(at.uplink, net.devices);
    if (!parent || keep.has(parent.path)) break;
    keep.add(parent.path);
    at = parent;
  }
  // Down: what hangs off it, level by level.
  let level = [start];
  for (let i = 0; i < depth && level.length; i++) {
    const next = net.devices.filter((d) => !keep.has(d.path) && level.some((l) => resolveDevice(d.uplink, net.devices)?.path === l.path));
    next.forEach((d) => keep.add(d.path));
    level = next;
  }
  return keep;
}

/** The network with only those devices in it, for drawing. */
export function subNetwork(net: Network, keep: Set<string>): Network {
  return {
    ...net,
    devices: net.devices.filter((d) => keep.has(d.path)),
    placements: net.placements.filter((p) => keep.has(p.device.path)),
  };
}
