import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNetwork } from "../src/network";
import { nextVerdict, ruleMatrix, rulesTable, rulesText, ruleTargets, unknownTargets, withVerdict } from "../src/rules";
import { DEVICES, segment } from "./fixtures";

const SEGS = [
  segment("VLAN 20 — IoT", { vlan: 20, name: "IoT", cidr: "192.168.20.0/24", allow: ["Internet"], deny: ["Home LAN", "Lab"] }),
  segment("Guest", { vlan: 30, name: "Guest", cidr: "192.168.30.0/24", allow: ["internet"], deny: ["vlan 20"] }),
  // In the store's order: VLANs by number, then untagged subnets.
  segment("Home LAN", { name: "Home LAN", cidr: "192.168.0.0/24", allow: ["internet", "[[VLAN 20 — IoT|IoT]]"] }),
];
const NET = buildNetwork(DEVICES, SEGS);

test("the matrix: lists read by title, note name or VLAN; the diagonal is the same segment", () => {
  const m = ruleMatrix(NET).map((row) => row.map((c) => c.verdict));
  assert.deepEqual(ruleTargets(NET).map((t) => t.label), ["VLAN 20 · IoT", "VLAN 30 · Guest", "Home LAN", "Internet"]);
  // Rows come in the network's segment order: IoT, Guest, Home LAN.
  assert.deepEqual(m, [
    ["same", "unset", "deny", "allow"],
    ["deny", "same", "unset", "allow"],
    ["allow", "unset", "same", "allow"],
  ]);
});

test("setting a verdict clears every other spelling of that target", () => {
  const iot = NET.segments[0];
  const home = ruleTargets(NET)[2];
  assert.deepEqual(withVerdict(iot, home, "allow"), { allow: ["Internet", "Home LAN"], deny: ["Lab"] });
  assert.deepEqual(withVerdict(iot, home, "unset"), { allow: ["Internet"], deny: ["Lab"] });
  assert.deepEqual(["unset", "allow", "deny"].map((v) => nextVerdict(v as "unset")), ["allow", "deny", "unset"]);
});

test("unknown names, the plain-words list and the table", () => {
  assert.deepEqual(unknownTargets(NET).map((u) => `${u.from.title}: ${u.name}`), ["IoT: Lab"]);
  assert.ok(rulesText(NET).includes("VLAN 20 · IoT → Home LAN: block"));
  assert.ok(rulesText(NET).includes("Home LAN → VLAN 20 · IoT: allow"));
  const table = rulesTable(NET).split("\n");
  assert.equal(table[0], "| From \\ To | VLAN 20 · IoT | VLAN 30 · Guest | Home LAN | Internet |");
  assert.equal(table[2], "| VLAN 20 · IoT | = | · | ✕ | ✓ |");
});
