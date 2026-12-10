import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CONNECTORS,
  STANDARDS,
  findConnector,
  findStandard,
  fits,
  speedChoices,
  standardsClash,
  standardsFor,
} from "../src/ethernet";
import { findIssues } from "../src/health";
import { buildNetwork } from "../src/network";
import { applyPortConfig, applyPortHardware, portChannelsToFrontmatter, portConfigToFrontmatter, portGroupsToFrontmatter, resolvePort } from "../src/ports";
import { applyMembership, bundleVerdict, electRoot, featureId, PortChannel } from "../src/switching";
import { SEGMENTS, TYPES, device } from "./fixtures";

const OPTS = { types: TYPES };
const codes = (devices: ReturnType<typeof device>[]) => findIssues(buildNetwork(devices, SEGMENTS), OPTS);
const find = (devices: ReturnType<typeof device>[], code: string) => codes(devices).filter((i) => i.code === code);

// ── The catalogue ──────────────────────────────────────────────────────────────

test("the catalogue: connectors and standards are found however they're spelt", () => {
  assert.equal(findConnector("sfp+")?.id, "SFP+");
  assert.equal(findConnector("RJ-45")?.id, "RJ45");
  assert.equal(findConnector("mtp")?.id, "MPO");
  assert.equal(findStandard("10gbase-sr")?.name, "10GBASE-SR");
  assert.equal(findStandard("1000Base-T")?.speed, 1000);
  assert.equal(findStandard("nonsense"), null);
  // Every name is unique, so a dropdown value always means one thing.
  assert.equal(new Set(STANDARDS.map((s) => s.name)).size, STANDARDS.length);
  assert.equal(new Set(CONNECTORS.map((c) => c.id)).size, CONNECTORS.length);
});

test("standards are offered only where they fit", () => {
  const sfp = findConnector("SFP")!;
  assert.ok(fits(findStandard("1000BASE-T")!, sfp), "copper SFP modules exist");
  assert.ok(fits(findStandard("1000BASE-LX")!, sfp));
  assert.ok(!fits(findStandard("10GBASE-SR")!, sfp), "an SFP cage doesn't run 10G");
  assert.ok(fits(findStandard("40GBASE-SR4")!, findConnector("QSFP+")));
  assert.ok(fits(findStandard("10GBASE-CR")!, findConnector("DAC")));
  assert.ok(!fits(findStandard("10GBASE-SR")!, findConnector("RJ45")));
  // RJ45 offers twisted pair and nothing else, at every speed it has.
  const rj = standardsFor("RJ45").flatMap((g) => g.standards);
  assert.ok(rj.every((s) => s.kind === "twisted-pair"));
  assert.deepEqual(rj.map((s) => s.name), ["10BASE-T", "100BASE-TX", "1000BASE-T", "2.5GBASE-T", "5GBASE-T", "10GBASE-T", "25GBASE-T", "40GBASE-T"]);
  // No connector: every standard, grouped by speed.
  assert.equal(standardsFor(null).flatMap((g) => g.standards).length, STANDARDS.length);
});

test("speed choices: the usual sets for the connector, then every rate", () => {
  const sfpPlus = speedChoices("SFP+", null);
  assert.equal(sfpPlus.usual[0], "10G");
  assert.ok(sfpPlus.usual.includes("1G/10G"));
  assert.ok(sfpPlus.every.includes("800G") && sfpPlus.every.includes("10M"));
  assert.ok(!sfpPlus.every.includes("10G"), "a rate isn't offered twice");
  // A standard puts its own rate first.
  assert.equal(speedChoices("SFP+", "10GBASE-LR").usual[0], "10G");
  assert.equal(speedChoices("RJ45", "2.5GBASE-T").usual[0], "2.5G");
});

test("optics that can't see each other are called; the same optic at another reach isn't", () => {
  assert.match(standardsClash("10GBASE-SR", "10GBASE-LR")!, /multimode/);
  assert.match(standardsClash("10GBASE-SR", "10GBASE-CR")!, /twinax/);
  assert.match(standardsClash("10GBASE-LR", "10GBASE-ER")!, /different optics/);
  assert.equal(standardsClash("1000BASE-LX", "1000BASE-LX10"), null);
  assert.equal(standardsClash("100GBASE-DR", "100GBASE-FR1"), null);
  assert.equal(standardsClash("1000BASE-T", "1000BASE-SX"), null, "copper against fibre is the medium check's job");
  assert.equal(standardsClash(null, "10GBASE-SR"), null);
});

// ── Reading and writing ports ──────────────────────────────────────────────────

test("a standard sets the medium and the speed: a copper module makes an SFP cage copper", () => {
  const sw = device("SW", {
    device: "switch",
    ports: 4,
    port_groups: [
      { ports: "1-2", connector: "sfp", standard: "1000base-t" },
      { ports: "3", connector: "SFP+", standard: "10GBASE-SR" },
      { ports: "4", connector: "SFP+" },
    ],
  });
  assert.equal(sw.portGroups[0].standard, "1000BASE-T", "the catalogue's spelling");
  assert.equal(resolvePort(sw, 1).medium, "copper");
  assert.deepEqual(resolvePort(sw, 1).speeds, [1000], "speed from the standard when none is written");
  assert.equal(resolvePort(sw, 3).medium, "fibre");
  assert.deepEqual(resolvePort(sw, 3).speeds, [10000]);
  assert.equal(resolvePort(sw, 4).medium, "fibre", "an empty cage is still read as optical");
});

test("port protocols, voice VLAN and shutdown read and write back", () => {
  const sw = device("SW", {
    device: "switch",
    ports: 4,
    port_config: [{ port: 2, mode: "access", vlan: 20, voice_vlan: 30, features: ["PortFast", "BPDU Guard", "802.1x", "macsec"], shutdown: "yes" }],
  });
  const c = sw.portConfig[0];
  assert.deepEqual(c.features, ["portfast", "bpdu-guard", "dot1x", "macsec"], "unknown ones kept as written");
  assert.equal(c.voiceVlan, 30);
  assert.equal(c.shutdown, true);
  const [out] = portConfigToFrontmatter(sw.portConfig);
  assert.deepEqual(out, { port: 2, mode: "access", vlan: 20, voice_vlan: 30, features: ["portfast", "bpdu-guard", "dot1x", "macsec"], shutdown: true });
  assert.equal(featureId("bpduguard"), "bpdu-guard");
});

test("hardware edits keep the standard, and config edits leave it alone", () => {
  const groups = applyPortHardware([], [1, 2], { medium: "fibre", connector: "SFP+", speeds: [10000], standard: "10GBASE-LR", poe: null, label: null });
  assert.deepEqual(portGroupsToFrontmatter(groups), [{ ports: "1-2", speeds: "10G", medium: "fibre", connector: "SFP+", standard: "10GBASE-LR" }]);
  const configs = applyPortConfig(
    [{ port: 1, mode: "access", vlan: null, allowed: [], label: null, medium: null, connector: null, speeds: [], standard: "10GBASE-SR", features: [], voiceVlan: null, shutdown: false }],
    [1],
    { mode: "trunk", vlan: 1, allowed: [], label: null, features: ["udld"], voiceVlan: null, shutdown: false }
  );
  assert.equal(configs[0].standard, "10GBASE-SR");
  assert.deepEqual(configs[0].features, ["udld"]);
  // Nothing set at all still removes the entry.
  assert.deepEqual(applyPortConfig(configs, [1], { mode: null, vlan: null, allowed: [], label: null, features: [], voiceVlan: null, shutdown: false }), []);
});

test("port channels: read, joined, left, written", () => {
  const sw = device("SW", { device: "switch", ports: 8, port_channels: [{ id: "Po1", ports: "7-8", mode: "active" }] });
  assert.deepEqual(sw.portChannels, [{ id: 1, ports: [7, 8], protocol: "lacp", mode: "active", label: null }], "LACP from the mode");
  assert.equal(resolvePort(sw, 8).channel?.id, 1);
  let chans: PortChannel[] = applyMembership(sw.portChannels, [5, 6], { kind: "new", protocol: "static", mode: "on", label: "to the NAS" });
  assert.deepEqual(chans.map((c) => [c.id, c.ports]), [[1, [7, 8]], [2, [5, 6]]]);
  // A port moves rather than being in two channels.
  chans = applyMembership(chans, [6], { kind: "existing", id: 1, protocol: "lacp", mode: "active", label: null });
  assert.deepEqual(chans.map((c) => [c.id, c.ports]), [[1, [6, 7, 8]], [2, [5]]]);
  chans = applyMembership(chans, [5], { kind: "none" });
  assert.deepEqual(chans.map((c) => c.id), [1], "an empty channel goes");
  assert.deepEqual(portChannelsToFrontmatter(chans), [{ id: 1, ports: "6-8", protocol: "lacp", mode: "active" }]);
});

test("whether a bundle forms, from both ends' protocol and mode", () => {
  const ch = (protocol: PortChannel["protocol"], mode: PortChannel["mode"]): PortChannel => ({ id: 1, ports: [1, 2], protocol, mode, label: null });
  assert.equal(bundleVerdict(ch("lacp", "active"), ch("lacp", "passive")), null);
  assert.match(bundleVerdict(ch("lacp", "passive"), ch("lacp", "passive"))!, /neither starts/);
  assert.match(bundleVerdict(ch("pagp", "auto"), ch("pagp", "auto"))!, /neither starts/);
  assert.match(bundleVerdict(ch("lacp", "active"), ch("pagp", "desirable"))!, /LACP and the other PAgP/);
  assert.match(bundleVerdict(ch("static", "on"), ch("lacp", "active"))!, /static/);
  assert.equal(bundleVerdict(ch(null, null), ch("lacp", "active")), null, "unknown is not a fault");
});

// ── Health ─────────────────────────────────────────────────────────────────────

const core = (extra: Record<string, unknown> = {}) =>
  device("Core", { device: "switch", ip: "192.168.0.5/24", mac: "aa:00:00:00:00:05", ports: 8, managed: true, port_channels: [{ id: 1, ports: "7-8", protocol: "lacp", mode: "active" }], ...extra });
const access = (extra: Record<string, unknown> = {}) =>
  device("Access", {
    device: "switch",
    ip: "192.168.0.6/24",
    mac: "aa:00:00:00:00:06",
    ports: 8,
    managed: true,
    uplink: "[[Core]]",
    uplink_port: 7,
    local_port: 1,
    port_channels: [{ id: 1, ports: "1-2", protocol: "lacp", mode: "passive" }],
    ...extra,
  });

test("a bundle claims all its members, so a second cable on one is a conflict", () => {
  assert.equal(find([core(), access()], "port-conflict").length, 0, "both members belong to the one link");
  const intruder = device("Laptop", { device: "laptop", ip: "192.168.0.70/24", uplink: "[[Core]]", uplink_port: 8 });
  const [conflict] = find([core(), access(), intruder], "port-conflict");
  assert.match(conflict.message, /Port 8 on Core/);
});

test("a bundle that can't form, or with only one end bundled, is reported", () => {
  assert.equal(find([core(), access()], "channel-wont-form").length, 0);
  const passive = core({ port_channels: [{ id: 1, ports: "7-8", protocol: "lacp", mode: "passive" }] });
  assert.match(find([passive, access()], "channel-wont-form")[0].message, /both ends are LACP passive/);
  const plain = access({ port_channels: [] });
  assert.match(find([core(), plain], "channel-one-sided")[0].message, /Access port 1 is a plain port/);
  const short = access({ port_channels: [{ id: 1, ports: "1", protocol: "lacp", mode: "active" }] });
  assert.equal(find([core(), short], "channel-size-mismatch").length, 1);
});

test("a channel's members have to match, and a port can only be in one", () => {
  const mixed = core({
    port_groups: [{ ports: "7", speeds: "1G", medium: "copper" }, { ports: "8", speeds: "10G", medium: "fibre" }],
    port_config: [{ port: 7, mode: "trunk", vlan: 1 }, { port: 8, mode: "access", vlan: 20 }],
  });
  assert.equal(find([mixed], "channel-mixed-hardware").length, 1);
  assert.equal(find([mixed], "channel-mixed-config").length, 1);
  const twice = core({ port_channels: [{ id: 1, ports: "7-8", mode: "active" }, { id: 2, ports: "8", mode: "active" }] });
  assert.equal(find([twice], "port-in-two-channels").length, 1);
  const wrong = core({ port_channels: [{ id: 1, ports: "7-8", protocol: "lacp", mode: "desirable" }] });
  assert.equal(find([wrong], "channel-mode-protocol").length, 1);
});

test("BPDU guard facing a switch, and a link on a shut port, are warned about", () => {
  const guarded = core({ port_channels: [], port_config: [{ port: 7, mode: "access", vlan: 1, features: ["bpdu-guard"] }] });
  const sw = access({ port_channels: [] });
  assert.match(find([guarded, sw], "bpdu-guard-to-switch")[0].message, /shuts itself/);
  // An end device behind BPDU guard is exactly what it's for.
  const pc = device("PC", { device: "laptop", ip: "192.168.0.71/24", uplink: "[[Core]]", uplink_port: 7 });
  assert.equal(find([guarded, pc], "bpdu-guard-to-switch").length, 0);
  const shut = core({ port_channels: [], port_config: [{ port: 7, mode: "access", shutdown: true }] });
  assert.equal(find([shut, pc], "port-shutdown-in-use").length, 1);
});

test("different optics at the two ends of a link are warned about", () => {
  const a = core({ port_channels: [], port_groups: [{ ports: "7", connector: "SFP+", standard: "10GBASE-SR" }] });
  const b = access({ port_channels: [], port_groups: [{ ports: "1", connector: "SFP+", standard: "10GBASE-LR" }] });
  assert.match(find([a, b], "link-optics-mismatch")[0].message, /multimode/);
});

test("spanning tree: the root bridge should be the core switch", () => {
  const root = electRoot([
    { path: "a", title: "A", priority: 32768, mac: "aa:00:00:00:00:02", depth: 0 },
    { path: "b", title: "B", priority: 32768, mac: "aa:00:00:00:00:01", depth: 1 },
  ]);
  assert.equal(root?.title, "B", "a tie goes to the lowest MAC");
  // The access switch has the older (lower) MAC, so with default priorities it wins — the classic fault.
  const c = core({ port_channels: [], stp_mode: "rstp", mac: "aa:00:00:00:00:09" });
  const a = access({ port_channels: [], stp_mode: "rstp", mac: "aa:00:00:00:00:01" });
  assert.match(find([c, a], "stp-root-not-core")[0].message, /make Access the root bridge.*Give Core a lower priority/);
  const fixed = core({ port_channels: [], stp_mode: "rstp", stp_priority: 4096, mac: "aa:00:00:00:00:09" });
  assert.equal(find([fixed, a], "stp-root-not-core").length, 0);
  assert.equal(find([core({ port_channels: [], stp_priority: 5000 }), a], "stp-priority-invalid").length, 1);
});
