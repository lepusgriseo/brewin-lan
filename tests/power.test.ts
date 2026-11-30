import { strict as assert } from "node:assert";
import { test } from "node:test";
import { buildNetwork } from "../src/network";
import { classForWatts, isPd, isPse, mainsDraw, POE_CLASS_BY_ID, poeDraw, poeSupplies, siteTotal } from "../src/power";
import { findIssues } from "../src/health";
import { device, TYPES } from "./fixtures";

const net = (...devices: ReturnType<typeof device>[]) => buildNetwork(devices, []);

// A switch shaped like the real XMG-108HP: eight PoE++ ports rated 60 W each, but only 100 W of
// budget between them. The gap between those two numbers is the whole point of the feature.
const SWITCH = () =>
  device("Zyxel XMG-108HP", {
    device: "l2-switch",
    ports: 9,
    poe_budget: 100,
    poe_max_per_port: 60,
    poe_standard: "802.3bt Type 3",
    watts: 2.74,
    port_groups: [{ ports: "1-8", speeds: "2.5G", medium: "copper", connector: "RJ45", poe: true }, { ports: "9", speeds: "10G", medium: "fibre", connector: "SFP+", poe: false }],
  });

test("watts survive being written with decimals and a unit", () => {
  const d = device("Thing", { watts: "2.74 W" });
  assert.equal(d.power.watts, 2.74, "the integer-only reader would have given 2");
  assert.equal(device("Thing", { watts: 6.2 }).power.watts, 6.2);
  assert.equal(device("Thing", { watts: "1,200W" }).power.watts, 1200);
});

test("a device is a PD if it says so, or if it names a class or a draw", () => {
  assert.ok(isPd(device("Cam", { poe_class: 4 })));
  assert.ok(isPd(device("Cam", { poe_watts: 7 })));
  assert.ok(isPd(device("Cam", { poe_powered: true })));
  assert.ok(!isPd(device("Laptop", { watts: 45 })));
  assert.ok(!isPd(device("Cam", { poe_powered: false })), "an explicit no wins over nothing else");
});

test("a budget is what makes something a PSE", () => {
  assert.ok(isPse(SWITCH()));
  assert.ok(!isPse(device("Dumb switch", { ports: 5 })));
});

test("the budget is charged the PSE-side figure, not what the device receives", () => {
  // Class 6: 60 W reserved at the switch, 51 W delivered. Budgeting the 51 would invent headroom.
  const draw = poeDraw(device("Cam", { poe_class: 6 }));
  assert.equal(draw.watts, 60);
  assert.equal(draw.source, "class");
  assert.equal(POE_CLASS_BY_ID.get(6)!.pd, 51);
});

test("a measured draw beats the class maximum", () => {
  const draw = poeDraw(device("Cam", { poe_class: 6, poe_watts: 12.4 }));
  assert.equal(draw.watts, 12.4);
  assert.equal(draw.source, "measured");
});

test("nothing is invented when no figure exists", () => {
  assert.deepEqual(mainsDraw(device("Mystery", {})), { watts: null, source: "unknown" });
  assert.deepEqual(poeDraw(device("Mystery", { poe_powered: true })), { watts: null, source: "unknown" });
});

test("a measured mains figure beats the datasheet", () => {
  const d = device("NAS", { watts: 40, watts_measured: 31.5 });
  assert.deepEqual(mainsDraw(d), { watts: 31.5, source: "measured" });
});

test("PoE loads are gathered from the uplinks that already exist", () => {
  const n = net(
    SWITCH(),
    device("AP", { poe_class: 4, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 }),
    device("Camera", { poe_class: 3, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 2 }),
    device("Laptop", { watts: 45, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 8 })
  );
  const [supply] = poeSupplies(n);
  assert.equal(supply.loads.length, 2, "the laptop is not a PD and does not count");
  assert.equal(supply.allocated, 30 + 15.4);
  assert.equal(supply.headroom, 100 - 45.4);
  assert.ok(!supply.overBudget);
});

test("100 W of budget cannot run two 60 W devices, whatever the ports are rated at", () => {
  const n = net(
    SWITCH(),
    device("Cam A", { poe_class: 6, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 }),
    device("Cam B", { poe_class: 6, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 2 })
  );
  const [supply] = poeSupplies(n);
  assert.equal(supply.allocated, 120);
  assert.ok(supply.overBudget);
  assert.equal(supply.headroom, -20);

  const issues = findIssues(n, { types: TYPES });
  const over = issues.find((i) => i.code === "poe-over-budget");
  assert.ok(over, "and it is reported as a contradiction");
  assert.equal(over!.severity, "error");
});

test("a powered device on a port with no power is an error", () => {
  // Port 9 is the SFP+ uplink cage, declared poe: false.
  const n = net(SWITCH(), device("Cam", { poe_class: 4, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 9 }));
  const [supply] = poeSupplies(n);
  assert.ok(supply.loads[0].onNonPoePort);
  const issue = findIssues(n, { types: TYPES }).find((i) => i.code === "poe-on-dead-port");
  assert.equal(issue?.severity, "error");
});

test("an unrecorded port is a gap, not a fault", () => {
  const n = net(SWITCH(), device("Cam", { poe_class: 4, uplink: "[[Zyxel XMG-108HP]]" }));
  assert.ok(!poeSupplies(n)[0].loads[0].onNonPoePort);
});

test("one device wanting more than a port can give is flagged", () => {
  const n = net(SWITCH(), device("Hungry", { poe_watts: 75, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 }));
  assert.ok(poeSupplies(n)[0].loads[0].overPortLimit);
  assert.equal(findIssues(n, { types: TYPES }).find((i) => i.code === "poe-over-port-limit")?.severity, "warn");
});

test("a PD with no figure is counted as unknown rather than as zero", () => {
  const n = net(SWITCH(), device("Cam", { poe_powered: true, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 }));
  const [supply] = poeSupplies(n);
  assert.equal(supply.unknownCount, 1);
  assert.equal(supply.allocated, 0, "and the total is therefore an understatement, which the UI says");
  assert.ok(findIssues(n, { types: TYPES }).some((i) => i.code === "poe-draw-unrecorded"));
});

test("site total keeps mains and PoE apart so nothing is counted twice", () => {
  const n = net(
    SWITCH(),
    device("Router", { device: "router", watts: 10 }),
    device("AP", { poe_class: 4, uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 })
  );
  const total = siteTotal(n, 27);
  assert.equal(total.mainsWatts, 12.74, "the switch's own 2.74 W plus the router's 10 W");
  assert.equal(total.poeWatts, 30, "the AP, charged at its class");
  assert.equal(total.totalWatts, 42.74);
  assert.equal(total.unknownDevices.length, 0);
});

test("kWh and cost follow from the continuous draw", () => {
  const n = net(device("Thing", { watts: 100 }));
  const total = siteTotal(n, 27);
  assert.equal(total.kwhPerDay, 2.4);
  assert.equal(Math.round(total.kwhPerYear), 876);
  assert.equal(Math.round(total.costPerYear * 100) / 100, 236.52);
});

test("devices with no figure are named rather than silently dropped", () => {
  const total = siteTotal(net(device("Known", { watts: 5 }), device("Mystery", {})), 27);
  assert.equal(total.countedDevices, 1);
  assert.deepEqual(total.unknownDevices.map((d) => d.title), ["Mystery"]);
});

test("retired kit stays out unless asked for", () => {
  const n = net(SWITCH(), device("Old cam", { poe_class: 6, status: "retired", uplink: "[[Zyxel XMG-108HP]]", uplink_port: 1 }));
  assert.equal(poeSupplies(n)[0].allocated, 0);
  assert.equal(poeSupplies(n, true)[0].allocated, 60);
});

test("classForWatts says what standard a draw needs", () => {
  assert.equal(classForWatts(5)!.cls, 2);
  assert.equal(classForWatts(20)!.cls, 4);
  assert.equal(classForWatts(50)!.cls, 6);
  assert.equal(classForWatts(200), null, "nothing in the standard goes that high");
});

test("a class outside 0-8 is treated as absent rather than acted on", () => {
  assert.equal(device("Odd", { poe_class: 12 }).power.poeClass, null);
  assert.equal(device("Odd", { poe_class: 4 }).power.poeClass, 4);
});

test("an estimate is used when nothing better exists, and never passes as a datasheet figure", () => {
  const d = device("Router", { watts_estimated: 8.5 });
  assert.deepEqual(mainsDraw(d), { watts: 8.5, source: "estimated" });
});

test("a datasheet figure beats an estimate, and a measurement beats both", () => {
  assert.equal(mainsDraw(device("X", { watts: 6.16, watts_estimated: 10 })).source, "declared");
  assert.equal(mainsDraw(device("X", { watts: 6.16, watts_estimated: 10, watts_measured: 7.1 })).source, "measured");
});

test("the site total reports how much of itself rests on estimates", () => {
  const n = net(device("Known", { watts: 6.16 }), device("Guessed", { watts_estimated: 8.5 }));
  const total = siteTotal(n, 27);
  assert.equal(total.mainsWatts, 14.66);
  assert.equal(total.estimatedWatts, 8.5);
  assert.equal(total.estimatedDevices, 1);
  assert.equal(total.unknownDevices.length, 0, "an estimate is a figure, so it is not 'unknown'");
});
