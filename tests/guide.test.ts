import { test } from "node:test";
import assert from "node:assert/strict";
import { choiceLabel, freePorts, portUse, uplinkChoices } from "../src/guide";
import { NET, SEGMENTS, TYPES } from "./fixtures";

const byTitle = (t: string) => NET.devices.find((d) => d.title === t)!;

test("a host's ports: what plugs in, and the one it uses itself", () => {
  // Router: Landing on 1, SW1 on 2. SW1 (5 ports): HomePi on 3.
  assert.deepEqual([...portUse(NET, byTitle("Router"))].sort(), [[1, ["Landing"]], [2, ["SW1"]]]);
  assert.deepEqual(freePorts(NET, byTitle("Router")), [3, 4]);
  assert.deepEqual(freePorts(NET, byTitle("SW1")), [1, 2, 4, 5]);
});

test("uplinks on the segment come first, with their free ports", () => {
  const lab = SEGMENTS.find((s) => s.title === "Lab link")!;
  const choices = uplinkChoices(NET, lab, TYPES);
  // HomePi is on the lab link, and hangs off SW1, but neither is the lab's — so no host is "on" it.
  assert.ok(choices.every((c) => c.device.type !== "laptop"));
  const home = SEGMENTS[0];
  const ordered = uplinkChoices(NET, home, TYPES).map(choiceLabel);
  assert.equal(ordered[0], "Landing · on this segment");
  assert.ok(ordered.includes("Router · on this segment · 2 of 4 ports free"));
  assert.ok(ordered.includes("SW1 · on this segment · 4 of 5 ports free"));
  assert.ok(!uplinkChoices(NET, home, TYPES, byTitle("SW1").path).some((c) => c.device.title === "SW1"));
});
