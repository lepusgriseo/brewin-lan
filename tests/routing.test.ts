import { test } from "node:test";
import assert from "node:assert/strict";

import { asBuilt, layerOf, planDiff, verdict } from "../src/design";
import { fhrpGroups, fhrpToFrontmatter, roleOf } from "../src/fhrp";
import { findIssues } from "../src/health";
import { buildNetwork } from "../src/network";
import { analyse, prefixOf, routingToFrontmatter, targetAddress, trace } from "../src/routing";
import { routeLines } from "../src/routingHealth";
import { staticRouteFrom } from "../src/parse";
import { TYPES, device, segment } from "./fixtures";
import type { Device } from "../src/types";

// A small campus: two HSRP routers on the user VLAN, a third router in OSPF area 1 with the servers,
// and an internet link on R1.
const SEGS = [
  segment("Users", { vlan: 10, cidr: "10.0.10.0/24", gateway: "10.0.10.1", dhcp_range: "10.0.10.100-10.0.10.200", allow: ["Servers", "internet"] }),
  segment("Servers", { vlan: 30, cidr: "10.0.30.0/24", gateway: "10.0.30.1" }),
  segment("R1-R2", { cidr: "10.0.12.0/30" }),
  segment("R2-R3", { cidr: "10.0.23.0/30" }),
];
const area = (network: string, a: number, extra: Record<string, unknown> = {}) => ({ network, area: a, ...extra });
const r1 = (extra: Record<string, unknown> = {}) =>
  device("R1", {
    device: "router",
    interfaces: ["10.0.10.2/24", "10.0.12.1/30", "203.0.113.2/30"],
    fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.1", priority: 110, preempt: true }],
    routes: ["0.0.0.0/0 via 203.0.113.1"],
    ospf: { router_id: "1.1.1.1", default_originate: true, networks: [area("10.0.10.0/24", 0, { passive: true }), area("10.0.12.0 0.0.0.3", 0)] },
    ...extra,
  });
const r2 = (extra: Record<string, unknown> = {}) =>
  device("R2", {
    device: "router",
    interfaces: ["10.0.10.3/24", "10.0.12.2/30", "10.0.23.1/30"],
    fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.1", priority: 100 }],
    ospf: { router_id: "2.2.2.2", networks: [area("10.0.10.0/24", 0, { passive: true }), area("10.0.12.0/30", 0), area("10.0.23.0/30", 1)] },
    ...extra,
  });
const r3 = (extra: Record<string, unknown> = {}) =>
  device("R3", { device: "router", interfaces: ["10.0.23.2/30", "10.0.30.1/24"], ospf: { router_id: "3.3.3.3", networks: ["10.0.23.0 0.0.0.3 area 1", "Servers area 1"] }, ...extra });

const issuesOf = (devices: Device[]) => findIssues(buildNetwork(devices, SEGS), { types: TYPES });
const codes = (devices: Device[]) => issuesOf(devices).map((i) => i.code);
const find = (devices: Device[], code: string) => issuesOf(devices).filter((i) => i.code === code);
const L3 = /^(ospf|eigrp|bgp|static|route|router|fhrp|rule|routing)/;

test("statements read the way IOS writes them", () => {
  assert.deepEqual(prefixOf("10.0.12.0 0.0.0.3"), { network: 0x0a000c00, prefix: 30 }, "a wildcard");
  assert.deepEqual(prefixOf("10.0.0.0 255.0.0.0"), { network: 0x0a000000, prefix: 8 }, "a netmask");
  assert.deepEqual(staticRouteFrom("ip route 0.0.0.0 0.0.0.0 192.0.2.1 250"), { to: "0.0.0.0 0.0.0.0", via: "192.0.2.1", distance: 250, label: null });
  assert.deepEqual(staticRouteFrom("10.9.0.0/16 via 10.0.12.2"), { to: "10.9.0.0/16", via: "10.0.12.2", distance: null, label: null });
  const r = r3().routing;
  assert.deepEqual(r.ospf?.networks.map((n) => [n.network, n.area]), [["10.0.23.0 0.0.0.3", 1], ["Servers", 1]]);
  // Written back as a person would type it, and read again unchanged.
  const out = routingToFrontmatter(r1().routing);
  assert.deepEqual(out.routes, [{ to: "0.0.0.0/0", via: "203.0.113.1" }]);
  assert.deepEqual(out.ospf, { router_id: "1.1.1.1", default_originate: true, networks: [{ network: "10.0.10.0/24", area: 0, passive: true }, { network: "10.0.12.0 0.0.0.3", area: 0 }] });
  assert.equal(out.eigrp, null);
  assert.deepEqual(device("X", { ospf: out.ospf, routes: out.routes }).routing, { ...r1().routing, eigrp: null, bgp: null });
  assert.deepEqual(fhrpToFrontmatter(r1().fhrp), [{ protocol: "hsrp", group: 10, vip: "10.0.10.1", priority: 110, preempt: true }]);
});

test("a working design: OSPF across two areas, HSRP, a default route — and nothing to report", () => {
  const all = [r1(), r2(), r3()];
  assert.deepEqual(codes(all).filter((c) => L3.test(c)), []);
  const net = buildNetwork(all, SEGS);
  const a = analyse(net);
  const lines = routeLines(a, all[0]);
  assert.ok(lines.includes("O    10.0.30.0/24 [110/2] via 10.0.12.2 (R2)"), lines.join("\n"));
  assert.ok(lines.includes("S*   0.0.0.0/0 [1/0] via 203.0.113.1"));
  // R3 learns the default R1 originates, two hops away.
  assert.ok(routeLines(a, all[2]).some((l) => l.startsWith("O    0.0.0.0/0 [110/2]")));
  const t = trace(a, all[0], targetAddress(SEGS[1]) as number);
  assert.equal(t.end, "delivered");
  assert.deepEqual(t.hops.map((h) => h.device.title), ["R1", "R2", "R3"]);
  assert.equal(trace(a, all[2], targetAddress(null) as number).end, "leaves", "out through the ISP");
  // HSRP: R1 is active on priority, and the VIP counts as the documented gateway.
  const g = fhrpGroups(net);
  assert.equal(roleOf(g, all[0], all[0].fhrp[0])?.role, "active");
  assert.ok(!codes(all).includes("gateway-undocumented") || find(all, "gateway-undocumented").every((i) => !/10\.0\.10\.1\b/.test(i.message)));
});

test("OSPF neighbours that won't form say why, and the traffic that depends on them is flagged", () => {
  const wrongArea = [r1(), r2(), r3({ ospf: { router_id: "3.3.3.3", networks: [area("10.0.23.0/30", 2), area("10.0.30.0/24", 1)] } })];
  assert.match(find(wrongArea, "ospf-area-mismatch")[0].message, /R2 and R3 .*areas differ \(1 and 2\), so they won't become neighbours/);
  assert.match(find(wrongArea, "rule-unroutable")[0].message, /VLAN 10 · Users may reach VLAN 30 · Servers, but R1 has no route to it and sends it out its default route to 203\.0\.113\.1/);

  const timers = [r1(), r2({ ospf: { router_id: "2.2.2.2", networks: [area("10.0.12.0/30", 0, { hello: 5 }), area("10.0.23.0/30", 1)] } }), r3()];
  assert.match(find(timers, "ospf-timer-mismatch")[0].message, /hello 10\/dead 40 and hello 5\/dead 20/);

  const sameId = [r1(), r2({ ospf: { router_id: "1.1.1.1", networks: [area("10.0.12.0/30", 0), area("10.0.23.0/30", 1)] } }), r3()];
  assert.ok(find(sameId, "router-id-duplicate").length >= 1);

  const unused = [r1(), r2(), r3({ ospf: { router_id: "3.3.3.3", networks: [area("10.0.23.0/30", 1), area("10.0.99.0/24", 1)] } })];
  assert.match(find(unused, "ospf-network-unused")[0].message, /10\.0\.99\.0\/24/);
});

test("areas have to meet at area 0", () => {
  // R2 no longer in area 0: area 1 has no ABR.
  const cut = [r1(), r2({ ospf: { router_id: "2.2.2.2", networks: [area("10.0.12.0/30", 1), area("10.0.23.0/30", 1)] } }), r3()];
  assert.ok(codes(cut).includes("ospf-area-mismatch"), "R1–R2 now differ");
  const flat = [r2({ ospf: { router_id: "2.2.2.2", networks: [area("10.0.23.0/30", 1)] } }), r3({ ospf: { router_id: "3.3.3.3", networks: [area("10.0.23.0/30", 1), area("10.0.30.0/24", 2)] } })];
  assert.ok(codes(flat).includes("ospf-no-backbone"));
});

test("static routes that can't install, and ones that only work recursively", () => {
  const bad = [r1({ routes: ["0.0.0.0/0 via 198.51.100.1"] }), r2(), r3()];
  assert.match(find(bad, "static-next-hop-unreachable")[0].message, /nothing in its table reaches the next hop 198\.51\.100\.1/);
  const self = [r1({ routes: ["0.0.0.0/0 via 10.0.12.1"] }), r2(), r3()];
  assert.match(find(self, "static-next-hop-unreachable")[0].message, /own address/);
  const recursive = [r1({ routes: ["0.0.0.0/0 via 203.0.113.1", "10.9.0.0/16 via 10.0.23.2"] }), r2(), r3()];
  assert.equal(find(recursive, "static-recursive").length, 1);
});

test("HSRP groups have to agree, and the hosts have to use the virtual address", () => {
  const v2 = [r1(), r2({ fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.1", version: 2 }] }), r3()];
  assert.match(find(v2, "fhrp-version-mismatch")[0].message, /versions 1 and 2/);
  const vip = [r1(), r2({ fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.254" }] }), r3()];
  assert.equal(find(vip, "fhrp-vip-mismatch").length, 1);
  const group = [r1(), r2({ fhrp: [{ protocol: "hsrp", group: 11, vip: "10.0.10.1" }] }), r3()];
  assert.equal(find(group, "fhrp-group-mismatch").length, 1);
  const proto = [r1(), r2({ fhrp: [{ protocol: "vrrp", group: 10, vip: "10.0.10.1" }] }), r3()];
  assert.equal(find(proto, "fhrp-protocol-mismatch").length, 1);
  const tie = [r1({ fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.1" }] }), r2(), r3()];
  assert.match(find(tie, "fhrp-priority-tie")[0].message, /R2 becomes active/, "same priority: the higher address (10.0.10.3) wins");
  const single = [r1(), r2({ fhrp: [] }), r3()];
  assert.equal(find(single, "fhrp-single").length, 1);
  // The segment pointing hosts at a real router address defeats the point.
  const seg = [segment("Users", { vlan: 10, cidr: "10.0.10.0/24", gateway: "10.0.10.2" }), ...SEGS.slice(1)];
  const net = buildNetwork([r1(), r2(), r3()], seg);
  assert.equal(findIssues(net, { types: TYPES }).filter((i) => i.code === "fhrp-gateway-not-vip").length, 1);
  // A VRRP owner may use its own address; HSRP may not.
  const owner = [r1({ fhrp: [{ protocol: "vrrp", group: 10, vip: "10.0.10.2" }] }), r2({ fhrp: [{ protocol: "vrrp", group: 10, vip: "10.0.10.2" }] }), r3()];
  assert.equal(find(owner, "fhrp-vip-taken").length, 0);
  const hsrpOwn = [r1({ fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.2" }] }), r2({ fhrp: [{ protocol: "hsrp", group: 10, vip: "10.0.10.2" }] }), r3()];
  assert.match(find(hsrpOwn, "fhrp-vip-taken")[0].message, /Only VRRP/);
});

test("EIGRP neighbours need the same AS", () => {
  const e = (as: number) => ({ eigrp: { as, networks: ["10.0.0.0/8"] }, ospf: null });
  const devices = [r2({ ...e(100), fhrp: [] }), r3({ ...e(200) })];
  assert.match(find(devices, "eigrp-as-mismatch")[0].message, /AS numbers differ \(100 and 200\)/);
  const same = [r2({ ...e(100), fhrp: [] }), r3({ ...e(100) })];
  assert.ok(routeLines(analyse(buildNetwork(same, SEGS)), same[0]).some((l) => l.startsWith("D    10.0.30.0/24 [90/1] via 10.0.23.2")));
});

test("BGP: both ends, the right AS, connected for eBGP, and networks that are in the table", () => {
  const isp = device("ISP", { device: "router", interfaces: ["203.0.113.1/30"], bgp: { as: 64500, networks: ["0.0.0.0/0"], default_originate: true, neighbours: [{ ip: "203.0.113.2", remote_as: 65001 }] } });
  const edge = (bgp: Record<string, unknown>) => r1({ routes: [], ospf: null, fhrp: [], bgp });
  const good = [isp, edge({ as: 65001, networks: ["10.0.10.0/24"], neighbours: [{ ip: "203.0.113.1", remote_as: 64500 }] })];
  assert.deepEqual(codes(good).filter((c) => c.startsWith("bgp")), ["bgp-network-missing"], "the ISP's 0.0.0.0/0 isn't in its own table");
  assert.ok(routeLines(analyse(buildNetwork(good, SEGS)), good[1]).some((l) => l.startsWith("B    0.0.0.0/0 [20/1] via 203.0.113.1 (ISP)")));
  const wrongAs = [isp, edge({ as: 65001, neighbours: [{ ip: "203.0.113.1", remote_as: 64501 }] })];
  assert.match(find(wrongAs, "bgp-remote-as-mismatch")[0].message, /remote AS 64501, but ISP is AS 64500/);
  const oneSided = [edge({ as: 65001, neighbours: [{ ip: "10.0.12.2", remote_as: 65002 }] }), r2({ ospf: null, fhrp: [], bgp: { as: 65002 } })];
  assert.equal(find(oneSided, "bgp-one-sided").length, 1);
  const far = [edge({ as: 65001, neighbours: [{ ip: "10.0.23.2", remote_as: 65003 }] }), r2({ fhrp: [] }), r3({ bgp: { as: 65003, neighbours: [{ ip: "10.0.12.1", remote_as: 65001 }] } })];
  assert.match(find(far, "bgp-ebgp-not-connected")[0].message, /ebgp-multihop/);
});

// ── Switching across links ───────────────────────────────────────────────────

const VSEGS = [segment("Users", { vlan: 10, cidr: "10.0.10.0/24", gateway: "10.0.10.1" }), segment("Cameras", { vlan: 20, cidr: "10.0.20.0/24", gateway: "10.0.20.1" })];
const core = (cfg: Record<string, unknown>[] = []) =>
  device("Core", { device: "l3-switch", managed: true, ports: 8, interfaces: ["10.0.10.1/24", "10.0.20.1/24"], port_config: [{ port: 1, mode: "trunk", vlan: 1, allowed: [10, 20] }, ...cfg] });
const access = (cfg: Record<string, unknown>[] = [{ port: 8, mode: "trunk", vlan: 1, allowed: [10, 20] }]) =>
  device("Access", { device: "switch", managed: true, ports: 8, uplink: "[[Core]]", uplink_port: 1, local_port: 8, port_config: [{ port: 3, mode: "access", vlan: 20 }, ...cfg] });
const cam = (port = 3) => device("Camera", { device: "camera", ip: "10.0.20.50/24", uplink: "[[Access]]", uplink_port: port });
const vfind = (devices: Device[], code: string) => findIssues(buildNetwork(devices, VSEGS), { types: TYPES }).filter((i) => i.code === code);

test("the two ends of a cable have to agree on access or trunk, and on the VLANs", () => {
  assert.equal(vfind([core(), access(), cam()], "link-mode-mismatch").length, 0);
  const mode = access([{ port: 8, mode: "access", vlan: 10 }]);
  assert.match(vfind([core(), mode, cam()], "link-mode-mismatch")[0].message, /one end is a trunk and the other an access port/);
  const native = access([{ port: 8, mode: "trunk", vlan: 99, allowed: [10, 20] }]);
  assert.match(vfind([core(), native, cam()], "link-native-mismatch")[0].message, /\(99 and 1\)/);
  const allowed = access([{ port: 8, mode: "trunk", vlan: 1, allowed: [10] }]);
  assert.match(vfind([core(), allowed, cam()], "link-allowed-mismatch")[0].message, /Core allows 20 that Access doesn't/);
});

test("a VLAN has to reach its gateway on every link of the way", () => {
  assert.equal(vfind([core(), access(), cam()], "vlan-not-carried").length, 0);
  // Into the wrong access port.
  const wrongPort = access([{ port: 8, mode: "trunk", vlan: 1, allowed: [10, 20] }, { port: 4, mode: "access", vlan: 10 }]);
  assert.match(vfind([core(), wrongPort, cam(4)], "vlan-not-carried")[0].message, /Camera is on VLAN 20 · Cameras but plugs into Access port 4, an access port in VLAN 10, so it can't reach Core, the gateway/);
  // The uplink trunk doesn't allow VLAN 20, so the camera can't reach the core where its gateway lives.
  const pruned = access([{ port: 8, mode: "trunk", vlan: 1, allowed: [10] }]);
  const msg = vfind([core([{ port: 1, mode: "trunk", vlan: 1, allowed: [10] }]), pruned, cam()], "vlan-not-carried").map((i) => i.message);
  assert.ok(msg.some((m) => /VLAN 20 · Cameras stops at .* a trunk that doesn't allow it .*Camera can't reach Core, the gateway/.test(m)), msg.join("\n"));
  // Nothing recorded on the ports: nothing to say.
  const bare = device("Access", { device: "switch", ports: 8, uplink: "[[Core]]", uplink_port: 1, local_port: 8 });
  assert.equal(vfind([core(), bare, cam()], "vlan-not-carried").length, 0);
});

// ── Planning ─────────────────────────────────────────────────────────────────

test("planning: issues by layer, what the planned devices add, and a verdict", () => {
  assert.equal(layerOf("ospf-area-mismatch"), "routing");
  assert.equal(layerOf("fhrp-vip-mismatch"), "gateways");
  assert.equal(layerOf("link-native-mismatch"), "switching");
  assert.equal(layerOf("link-medium-mismatch"), "physical");
  assert.equal(layerOf("rule-unroutable"), "rules");
  assert.equal(layerOf("duplicate-ip"), "addressing");
  // R3 is only planned, in the wrong area: the plan adds the fault, the built network doesn't have it.
  const planned = r3({ status: "planned", ospf: { router_id: "3.3.3.3", networks: [area("10.0.23.0/30", 2), area("10.0.30.0/24", 1)] } });
  const net = buildNetwork([r1(), r2(), planned], SEGS);
  const withPlan = findIssues(net, { types: TYPES });
  const built = findIssues(asBuilt(net), { types: TYPES });
  const diff = planDiff(withPlan, built);
  assert.ok(diff.added.some((i) => i.code === "ospf-area-mismatch"));
  assert.ok(!built.some((i) => i.code === "ospf-area-mismatch"));
  assert.equal(verdict(withPlan).ok, false);
  assert.match(verdict([]).text, /Nothing in this design stops it working/);
});
