import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNetwork } from "../src/network";
import { cableRuns, cableSchedule, panelPorts, runIssues, runText } from "../src/runs";
import { DEVICES, SEGMENTS, device } from "./fixtures";

const PANEL = device("Patch A", { device: "patch panel", ports: 12, location: "Office" });
const withRuns = DEVICES.map((d) =>
  d.title === "HomePi" ? { ...d, cable: "C-002", patch: "Patch A", patchPort: 3, localPort: 1 } :
  d.title === "Laptop" ? { ...d, cable: "C-001", patch: "Patch A", patchPort: 3 } :
  d.title === "Phone" ? { ...d, cable: "C-001", patch: "Patch B", patchPort: 14 } : d
);
const NET = buildNetwork([...withRuns, PANEL], SEGMENTS);

test("a patch panel is kept apart from the devices, and found by its alias", () => {
  assert.equal(PANEL.type, "patch-panel");
  assert.deepEqual(NET.panels.map((p) => p.title), ["Patch A"]);
  assert.ok(!NET.devices.some((d) => d.title === "Patch A"));
  assert.ok(NET.byPath.has(PANEL.path));
});

test("runs read port to port, by cable label", () => {
  const runs = cableRuns(NET);
  assert.deepEqual(runs.slice(0, 3).map(runText), [
    "Laptop ─ C-001 ─ Patch A :3 ─ Landing",
    "Phone ─ C-001 ─ Patch B :14 ─ Landing",
    "HomePi :1 ─ C-002 ─ Patch A :3 ─ SW1 :3",
  ]);
  const ports = panelPorts(NET, PANEL);
  assert.equal(ports.length, 12);
  assert.deepEqual(ports[2].runs.map((r) => r.device.title), ["Laptop", "HomePi"]);
});

test("shared panel ports and labels, unknown panels", () => {
  assert.deepEqual(runIssues(NET).map((i) => `${i.severity} ${i.code}`).sort(), [
    "error patch-port-clash",
    "warn cable-label-twice",
    "warn patch-unknown",
  ]);
  const table = cableSchedule(NET).split("\n");
  assert.equal(table[0], "| Cable | From | Port | Patch panel | Panel port | To | Port |");
  assert.equal(table[4], "| C-002 | HomePi | 1 | Patch A | 3 | SW1 | 3 |");
});
