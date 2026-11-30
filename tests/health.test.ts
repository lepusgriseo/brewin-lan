import { test } from "node:test";
import assert from "node:assert/strict";

import { countBySeverity, findIssues } from "../src/health";
import { buildNetwork } from "../src/network";
import { DEVICES, NET, SEGMENTS, TYPES, device, segment } from "./fixtures";

const OPTS = { types: TYPES };
const find = (net: ReturnType<typeof buildNetwork>, code: string) => findIssues(net, OPTS).filter((i) => i.code === code);

test("the fixture network has nothing actually broken", () => {
  const { error } = countBySeverity(findIssues(NET, OPTS));
  assert.equal(error, 0, "a healthy network must produce no errors at all, or the list is noise");
});

test("but it does report the gaps: an unexplained address and a missing segment note", () => {
  // HomePi's WireGuard address falls in no segment — a real gap in the documentation.
  const noSegment = find(NET, "no-segment");
  assert.equal(noSegment.length, 1);
  assert.match(noSegment[0].message, /10\.66\.0\.1/);
});

test("two devices on one address is an error naming both", () => {
  const clash = device("Printer", { device: "printer", ip: "192.168.0.42/24", mac: "cc:cc:cc:00:00:01" });
  const net = buildNetwork([...DEVICES, clash], SEGMENTS);
  const [issue] = find(net, "duplicate-ip");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /192\.168\.0\.42 is claimed by 2 interfaces/);
  assert.match(issue.message, /HomePi/);
  assert.match(issue.message, /Printer/);
  assert.ok(issue.otherPath);
});

test("one MAC on two devices is an error; the same NIC recorded twice is not", () => {
  const twin = device("Clone", { device: "laptop", ip: "192.168.0.90/24", mac: "bb:bb:bb:00:00:70" });
  assert.equal(find(buildNetwork([...DEVICES, twin], SEGMENTS), "duplicate-mac").length, 1);
  // A device with the same MAC on two of its own interface records is a documentation quirk, not
  // a clash on the wire.
  const selfSame = device("Dual", { device: "server", interfaces: [{ name: "eth0", ip: "192.168.0.91", mac: "dd:dd:dd:00:00:01" }, { name: "eth1", ip: "192.168.0.92", mac: "dd:dd:dd:00:00:01" }] });
  assert.equal(find(buildNetwork([selfSame], SEGMENTS), "duplicate-mac").length, 0);
});

test("a VLAN tag that contradicts the address is an error, not a silent reassignment", () => {
  const plug = device("Plug", { device: "iot", ip: "192.168.0.80/24", vlan: 20 });
  const [issue] = find(buildNetwork([plug], SEGMENTS), "ip-outside-segment");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /VLAN 20 · IoT but 192\.168\.0\.80 is outside 192\.168\.20\.0\/24/);
});

test("a VLAN with no segment note is reported once per interface", () => {
  const plug = device("Plug", { device: "iot", ip: "192.168.99.5/24", vlan: 99 });
  assert.deepEqual(find(buildNetwork([plug], SEGMENTS), "unknown-vlan").length, 1);
});

test("a wrong prefix is a warning even when the address is in range", () => {
  const nas = device("NAS", { device: "nas", ip: "192.168.0.30/16" });
  const [issue] = find(buildNetwork([nas], SEGMENTS), "prefix-mismatch");
  assert.match(issue.message, /uses \/16 but Home LAN is 192\.168\.0\.0\/24/);
});

test("a static address inside the DHCP pool is the classic home-network fault", () => {
  const server = device("Media", { device: "server", ip: "192.168.0.100/24", assign: "static" });
  const [issue] = find(buildNetwork([server], SEGMENTS), "static-in-pool");
  assert.equal(issue.severity, "warn");
  assert.match(issue.message, /the server can hand it to something else/);
  // A DHCP client in the pool is exactly right and must not be reported.
  const client = device("Tablet", { device: "tablet", ip: "192.168.0.101/24", assign: "dhcp" });
  assert.equal(find(buildNetwork([client], SEGMENTS), "static-in-pool").length, 0);
});

test("segment notes are checked too: gateway, pool and reservations against the CIDR", () => {
  const bad = segment("Broken", { name: "Broken", cidr: "10.5.0.0/24", gateway: "10.6.0.1", dhcp_range: "10.7.0.10-20", reserved: ["10.8.0.1"] });
  const issues = findIssues(buildNetwork([], [bad]), OPTS);
  const found = issues.map((i) => i.code);
  assert.ok(found.includes("gateway-outside-cidr"));
  assert.ok(found.includes("pool-outside-cidr"));
  assert.ok(found.includes("reserved-outside-cidr"));
  assert.equal(issues.find((i) => i.code === "gateway-outside-cidr")?.severity, "error");
});

test("a segment with no readable CIDR says so and stops there", () => {
  const vague = segment("Guest", { name: "Guest", cidr: "sometime soon" });
  const found = findIssues(buildNetwork([], [vague]), OPTS);
  assert.deepEqual(found.map((i) => i.code), ["segment-no-cidr"]);
});

test("overlapping segments and a reused VLAN id", () => {
  const a = segment("A", { vlan: 10, name: "A", cidr: "192.168.0.0/24" });
  const b = segment("B", { vlan: 10, name: "B", cidr: "192.168.0.128/25" });
  const found = findIssues(buildNetwork([], [a, b]), OPTS).map((i) => i.code);
  assert.ok(found.includes("segments-overlap"));
  assert.ok(found.includes("duplicate-vlan-id"));
});

test("uplink faults: unresolved, a loop, something that hosts nothing, a bad port", () => {
  const net = buildNetwork(
    [
      device("SW1", { device: "switch", ports: 5 }),
      device("Orphan", { device: "laptop", uplink: "[[Ghost]]" }),
      device("A", { device: "switch", uplink: "[[B]]" }),
      device("B", { device: "switch", uplink: "[[A]]" }),
      device("Odd", { device: "laptop", uplink: "[[Orphan]]" }),
      device("Far", { device: "laptop", uplink: "[[SW1]]", uplink_port: 9 }),
    ],
    SEGMENTS
  );
  const found = findIssues(net, OPTS);
  const has = (code: string) => found.some((i) => i.code === code);
  assert.ok(has("uplink-unresolved"));
  assert.ok(has("uplink-cycle"));
  assert.ok(has("uplink-not-a-host"));
  assert.ok(has("port-out-of-range"));
  assert.match(found.find((i) => i.code === "port-out-of-range")!.message, /port 9 on SW1, which has 5 ports/);
});

test("two devices on one switch port is an error", () => {
  const net = buildNetwork(
    [
      device("SW1", { device: "switch", ports: 5 }),
      device("A", { device: "laptop", uplink: "[[SW1]]", uplink_port: 3 }),
      device("B", { device: "desktop", uplink: "[[SW1]]", uplink_port: 3 }),
    ],
    SEGMENTS
  );
  const [issue] = find(net, "port-conflict");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /Port 3 on SW1 has 2 claims: A, B/);
});

test("an unknown device type is reported rather than quietly relabelled", () => {
  const net = buildNetwork([device("Thing", { device: "toaster", ip: "192.168.0.44/24" })], SEGMENTS);
  assert.match(find(net, "unknown-type")[0].message, /device type "toaster"/);
});

test("gaps are info, not faults: no MAC, no address at all, an undocumented gateway", () => {
  const net = buildNetwork([device("Bare", { device: "server", ip: "192.168.0.45/24" }), device("Nothing", { device: "iot" })], SEGMENTS);
  const found = findIssues(net, OPTS);
  assert.equal(found.find((i) => i.code === "no-mac")?.severity, "info");
  assert.ok(found.some((i) => i.code === "no-address"));
  // Nothing in this cut-down network claims .1, so the gateway is undocumented.
  assert.ok(found.some((i) => i.code === "gateway-undocumented"));
  // In the full fixture the router documents .1 and HomePi's eth0 documents the lab gateway, so
  // the only one left unclaimed is the IoT VLAN nothing is plugged into yet.
  assert.deepEqual(
    findIssues(NET, OPTS)
      .filter((i) => i.code === "gateway-undocumented")
      .map((i) => i.message),
    ["Nothing documents 192.168.20.1, the gateway of VLAN 20 · IoT."]
  );
});

test("retired kit is documentation, not a clash", () => {
  const old = device("Old Pi", { device: "sbc", status: "retired", ip: "192.168.0.42/24" });
  assert.equal(find(buildNetwork([...DEVICES, old], SEGMENTS), "duplicate-ip").length, 0);
  assert.equal(findIssues(buildNetwork([...DEVICES, old], SEGMENTS), { ...OPTS, includeRetired: true }).filter((i) => i.code === "duplicate-ip").length, 1);
});

test("errors sort above warnings above information", () => {
  const net = buildNetwork([...DEVICES, device("Clash", { device: "printer", ip: "192.168.0.42/24" })], SEGMENTS);
  const severities = findIssues(net, OPTS).map((i) => i.severity);
  const rank = { error: 0, warn: 1, info: 2 } as const;
  assert.deepEqual(severities, [...severities].sort((a, b) => rank[a] - rank[b]));
});

test("a device's own uplink port is occupied on it, not just on the far end", () => {
  // SW2 plugs into SW1 port 24 using its own port 1 — so SW2's port 1 is taken, and a laptop
  // claiming it is a conflict. This was invisible before both ends were recorded.
  const net = buildNetwork(
    [
      device("SW1", { device: "l2-switch", ports: 24 }),
      device("SW2", { device: "l2-switch", ports: 8, uplink: "[[SW1]]", uplink_port: 24, local_port: 1 }),
      device("Laptop", { device: "laptop", uplink: "[[SW2]]", uplink_port: 1 }),
    ],
    SEGMENTS
  );
  const [issue] = find(net, "port-conflict");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /Port 1 on SW2 has 2 claims: the uplink to SW1, Laptop/);
  // The far end is fine: nothing else claims SW1's port 24.
  assert.equal(find(net, "port-conflict").length, 1);
});

test("a local port beyond the device's own port count is reported against that device", () => {
  const net = buildNetwork(
    [device("SW1", { device: "l2-switch", ports: 24 }), device("SW2", { device: "l2-switch", ports: 5, uplink: "[[SW1]]", uplink_port: 24, local_port: 9 })],
    SEGMENTS
  );
  const [issue] = find(net, "local-port-out-of-range");
  assert.match(issue.message, /SW2 uses its own port 9 for the link to SW1, but it has 5 ports/);
  assert.ok(issue.path?.endsWith("SW2.md"), "reported against SW2, not the far end");
});

test("a local port with nothing to connect to is a leftover", () => {
  const net = buildNetwork([device("SW2", { device: "l2-switch", ports: 8, local_port: 1 })], SEGMENTS);
  assert.match(find(net, "local-port-without-uplink")[0].message, /records its own port 1 as used by a link, but names no uplink/);
});

test("an unmanaged switch cannot carry the VLANs its ports claim", () => {
  const unmanaged = device("Cheap switch", {
    device: "l2-switch",
    managed: false,
    ports: 8,
    port_config: [{ port: 1, mode: "trunk", vlan: 1, allowed: [1, 20] }, { port: 2, mode: "access", vlan: 20 }],
  });
  const [issue] = find(buildNetwork([unmanaged], SEGMENTS), "unmanaged-switch-vlans");
  assert.equal(issue.severity, "warn");
  assert.match(issue.message, /is unmanaged, so it cannot tag a frame, but 2 of its ports are configured with a VLAN/);

  // Managed: no complaint. Not recorded: also no complaint — silence is not a claim.
  const managed = device("Smart switch", { device: "l2-switch", managed: true, ports: 8, port_config: [{ port: 1, mode: "trunk", vlan: 1 }] });
  const unknown = device("Some switch", { device: "l2-switch", ports: 8, port_config: [{ port: 1, mode: "trunk", vlan: 1 }] });
  assert.equal(find(buildNetwork([managed, unknown], SEGMENTS), "unmanaged-switch-vlans").length, 0);
});

test("an unmanaged switch with no VLAN config is simply an unmanaged switch", () => {
  const net = buildNetwork([device("Cheap switch", { device: "l2-switch", managed: false, ports: 8 })], SEGMENTS);
  assert.equal(find(net, "unmanaged-switch-vlans").length, 0);
});

const CORE = {
  device: "l2-switch",
  ports: 12,
  port_groups: [
    { ports: "1-8", speeds: "10/100/1000", connector: "RJ45" },
    { ports: "9-11", speeds: "1/2.5G", connector: "RJ45" },
    { ports: 12, speeds: "10G", connector: "SFP+" },
  ],
};

test("a link is checked end to end once both ports are known", () => {
  // A 2.5G-capable switch on a gigabit port: the link works, but not at the speed either
  // datasheet advertises — which is the thing people are surprised by.
  const net = buildNetwork(
    [
      device("Core", CORE),
      device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 1, local_port: 8, port_groups: [{ ports: "1-8", speeds: "2.5G", connector: "RJ45" }] }),
    ],
    SEGMENTS
  );
  const [issue] = find(net, "link-speed-limited");
  assert.equal(issue.severity, "info");
  assert.match(issue.message, /runs at 1G — Core port 1 tops out there/);
});

test("fibre into RJ45 is an error, because no cable fixes it", () => {
  const net = buildNetwork(
    [
      device("Core", CORE),
      device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 12, local_port: 1, port_groups: [{ ports: "1-8", speeds: "2.5G", connector: "RJ45" }] }),
    ],
    SEGMENTS
  );
  const [issue] = find(net, "link-medium-mismatch");
  assert.equal(issue.severity, "error");
  assert.match(issue.message, /port 1 is copper but Core port 12 is fibre — that link needs a transceiver/);
});

test("two optics with no speed in common cannot come up at all", () => {
  // Copper falls back down the BASE-T ladder, so this is really a fibre problem: a 1G module in
  // the 10G-only cage on port 12.
  const net = buildNetwork(
    [
      device("Core", CORE),
      device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 12, local_port: 1, port_groups: [{ ports: 1, speeds: "1G", connector: "SFP" }] }),
    ],
    SEGMENTS
  );
  assert.match(find(net, "link-speed-mismatch")[0].message, /have no speed in common, so the link cannot come up/);
});

test("copper falling back down the ladder is not an incompatibility", () => {
  // 2.5G switch on the core's gigabit port: fine, and reported only as the speed it will run at.
  const net = buildNetwork(
    [
      device("Core", CORE),
      device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 1, local_port: 8, port_groups: [{ ports: "1-8", speeds: "2.5G", connector: "RJ45" }] }),
    ],
    SEGMENTS
  );
  assert.equal(find(net, "link-speed-mismatch").length, 0);
  assert.equal(find(net, "link-speed-limited").length, 1);
});

test("matching ends, and undescribed ends, are both left in peace", () => {
  const matched = buildNetwork(
    [
      device("Core", CORE),
      device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 9, local_port: 1, port_groups: [{ ports: "1-8", speeds: "1/2.5G", connector: "RJ45" }] }),
    ],
    SEGMENTS
  );
  assert.equal(findIssues(matched, OPTS).filter((i) => i.code.startsWith("link-")).length, 0);

  // Most ports are undocumented at first; that must not produce a wall of complaints.
  const bare = buildNetwork(
    [device("Core", { device: "l2-switch", ports: 12 }), device("Office", { device: "l2-switch", ports: 8, uplink: "[[Core]]", uplink_port: 9, local_port: 1 })],
    SEGMENTS
  );
  assert.equal(findIssues(bare, OPTS).filter((i) => i.code.startsWith("link-")).length, 0);
});

test("describing a port the device does not have is worth saying once", () => {
  const net = buildNetwork([device("Core", { device: "l2-switch", ports: 8, port_groups: [{ ports: "1-12", speeds: "1G" }] })], SEGMENTS);
  assert.match(find(net, "port-described-not-present")[0].message, /describes ports 9, 10, 11, 12, but has 8 ports/);
});

test("an unmanaged switch is not a gap for having no address", () => {
  const sw = device("Dumb switch", { device: "l2-switch", managed: false });
  const unknown = device("Mystery switch", { device: "l2-switch" });
  const gaps = (d: ReturnType<typeof device>) => find(buildNetwork([d], SEGMENTS), "no-address").length;
  assert.equal(gaps(sw), 0, "unmanaged: there is nothing to record");
  assert.equal(gaps(unknown), 1, "nobody has said whether it is managed: still worth asking");
});
