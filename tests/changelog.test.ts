import { test } from "node:test";
import assert from "node:assert/strict";
import { addressOf, changeText, parseChanges, recentChanges, runOf, uplinkOf } from "../src/changelog";
import { device } from "./fixtures";

test("the log reads plain dated lines, undated ones and mappings", () => {
  assert.deepEqual(
    parseChanges(["2026-12-01 address: 192.168.0.70/24 → 192.168.0.72/24", "moved to the loft", { date: "2026-12-03", change: "status: active → offline" }]),
    [
      { date: "2026-12-01", text: "address: 192.168.0.70/24 → 192.168.0.72/24" },
      { date: null, text: "moved to the loft" },
      { date: "2026-12-03", text: "status: active → offline" },
    ]
  );
  assert.deepEqual(parseChanges(undefined), []);
  assert.deepEqual(recentChanges(parseChanges(["2026-12-01 a", "2026-12-02 b", "2026-12-03 c"]), 2).map((c) => c.text), ["c", "b"]);
});

test("a change is only a change when the value differs", () => {
  assert.equal(changeText("status", "active", "active"), null);
  assert.equal(changeText("uplink", "SW1", "sw1"), null);
  assert.equal(changeText("MAC", null, ""), null);
  assert.equal(changeText("VLAN", null, "20"), "VLAN: none → 20");
});

test("what a device's address, link and cable read as", () => {
  const d = device("Box", { device: "server", ip: "192.168.0.9/24", uplink: "[[SW1]]", uplink_port: 3, local_port: 1, cable: "C-7", patch: "[[Patch A]]", patch_port: 2 });
  assert.equal(addressOf(d), "192.168.0.9/24");
  assert.equal(uplinkOf(d), "SW1, port 3, our port 1");
  assert.equal(runOf(d), "C-7 via Patch A port 2");
  assert.deepEqual(d.changes, []);
});
