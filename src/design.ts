// Planning: the health check read as a design review. Issues sorted by the layer they belong to,
// what the planned devices add or fix compared with the network as built, and a verdict. Pure.

import { buildNetwork, Network } from "./network";
import type { Issue } from "./types";

export type Layer = "physical" | "switching" | "addressing" | "gateways" | "routing" | "rules" | "power" | "records";

export const LAYERS: { id: Layer; title: string; blurb: string }[] = [
  { id: "physical", title: "Cabling and ports", blurb: "Media, speeds, optics, which port each cable uses." },
  { id: "switching", title: "VLANs and switching", blurb: "Access and trunk ports, VLANs across links, port channels, spanning tree." },
  { id: "addressing", title: "Addressing", blurb: "Subnets, gateways, DHCP pools, duplicates." },
  { id: "gateways", title: "Gateway redundancy", blurb: "HSRP, VRRP and GLBP groups." },
  { id: "routing", title: "Routing", blurb: "Static routes, OSPF, EIGRP, BGP: what installs and who becomes a neighbour." },
  { id: "rules", title: "Rules and reachability", blurb: "What may talk to what, and whether the routing can carry it there and back." },
  { id: "power", title: "Power", blurb: "PoE budgets and ports." },
  { id: "records", title: "Records", blurb: "Gaps in what's written down." },
];

const PREFIXES: [string, Layer][] = [
  ["poe-", "power"],
  ["rule-", "rules"],
  ["fhrp-", "gateways"],
  ["static-", "routing"],
  ["route-", "routing"],
  ["routing-", "routing"],
  ["router-id", "routing"],
  ["ospf-", "routing"],
  ["eigrp-", "routing"],
  ["bgp-", "routing"],
  ["channel-", "switching"],
  ["stp-", "switching"],
  ["vlan-", "switching"],
  ["bpdu-", "switching"],
  ["portfast-", "switching"],
  ["port-in-two-channels", "switching"],
  ["port-vlan-undefined", "switching"],
  ["link-mode-", "switching"],
  ["link-native-", "switching"],
  ["link-allowed-", "switching"],
  ["link-access-", "switching"],
  ["unmanaged-switch-vlans", "switching"],
  ["unknown-vlan", "switching"],
  ["unknown-voice-vlan", "switching"],
  ["duplicate-vlan-id", "switching"],
  ["link-", "physical"],
  ["port-", "physical"],
  ["local-port", "physical"],
  ["uplink-", "physical"],
  ["cable-", "physical"],
  ["patch-", "physical"],
  ["run-", "physical"],
  ["no-mac", "records"],
  ["no-address", "records"],
  ["no-uplink", "records"],
  ["unknown-type", "records"],
  ["cross-", "addressing"],
];

export function layerOf(code: string): Layer {
  for (const [p, layer] of PREFIXES) if (code.startsWith(p)) return layer;
  return "addressing";
}

/** The network without its planned devices: as it's built today. */
export function asBuilt(net: Network): Network {
  const built = buildNetwork([...net.devices.filter((d) => d.status !== "planned"), ...net.panels.filter((d) => d.status !== "planned")], net.segments, net.site);
  built.external = net.external;
  built.incoming = net.incoming;
  return built;
}

export function plannedCount(net: Network): number {
  return net.devices.filter((d) => d.status === "planned").length + net.panels.filter((d) => d.status === "planned").length;
}

const sig = (i: Issue) => `${i.code}|${i.message}`;

/** What the plan changes: issues that only exist with the planned devices in, and ones they clear. */
export function planDiff(withPlan: Issue[], built: Issue[]): { added: Issue[]; cleared: Issue[] } {
  const b = new Set(built.map(sig));
  const p = new Set(withPlan.map(sig));
  return { added: withPlan.filter((i) => !b.has(sig(i))), cleared: built.filter((i) => !p.has(sig(i))) };
}

export function isNewInPlan(issue: Issue, added: Issue[]): boolean {
  return added.some((a) => sig(a) === sig(issue));
}

/** One sentence on whether the design would work. */
export function verdict(issues: Issue[]): { ok: boolean; text: string } {
  const e = issues.filter((i) => i.severity === "error").length;
  const w = issues.filter((i) => i.severity === "warn").length;
  if (e) return { ok: false, text: `${e} problem${e === 1 ? "" : "s"} would stop part of this design working.${w ? ` ${w} more worth a look.` : ""}` };
  if (w) return { ok: true, text: `Nothing stops this design working, but ${w} thing${w === 1 ? "" : "s"} disagree${w === 1 ? "s" : ""} and could bite.` };
  return { ok: true, text: "Nothing in this design stops it working." };
}
