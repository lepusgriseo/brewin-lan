import { test } from "node:test";
import assert from "node:assert/strict";
import { planSegmentMove, planUplinkMove } from "../src/bulk";
import { NET, SEGMENTS } from "./fixtures";

const dev = (t: string) => NET.devices.find((d) => d.title === t)!;

test("moving to a segment: each gets its own free address; DHCP clients may use the pool", () => {
  const iot = SEGMENTS[1]; // 192.168.20.0/24, gateway .1, pool .100-199
  const plan = planSegmentMove(NET, [dev("SW1"), dev("Laptop"), dev("Phone")], iot);
  assert.deepEqual(plan.map((p) => [p.device.title, p.vlan, p.address]), [
    ["SW1", 20, "192.168.20.2/24"],
    ["Laptop", 20, "192.168.20.3/24"],
    ["Phone", 20, "192.168.20.4/24"],
  ]);
  // Already in the subnet: the address stays.
  assert.equal(planSegmentMove(NET, [dev("Laptop")], SEGMENTS[0])[0].address, null);
});

test("moving to an uplink never makes a loop", () => {
  const plan = planUplinkMove(NET, [dev("Router"), dev("SW1"), dev("Laptop")], dev("SW1"));
  assert.deepEqual(plan.map((p) => p.problem), ["SW1 hangs off it", "can't hang off itself", null]);
});
