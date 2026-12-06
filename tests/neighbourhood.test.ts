import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTopology } from "../src/topology";
import { neighbourhood, subNetwork } from "../src/neighbourhood";
import { NET, TYPES } from "./fixtures";

const titles = (s: Set<string>) => NET.devices.filter((d) => s.has(d.path)).map((d) => d.title).sort();
const path = (t: string) => NET.devices.find((d) => d.title === t)!.path;

test("up to the root, and one level down", () => {
  assert.deepEqual(titles(neighbourhood(NET, path("SW1"))), ["HomePi", "Router", "SW1"]);
  assert.deepEqual(titles(neighbourhood(NET, path("Laptop"))), ["Landing", "Laptop", "Router"]);
  assert.deepEqual(titles(neighbourhood(NET, path("Router"))), ["Landing", "Router", "SW1"]);
  assert.deepEqual(titles(neighbourhood(NET, path("Router"), 2)), ["HomePi", "Landing", "Laptop", "Phone", "Router", "SW1"]);
  assert.equal(neighbourhood(NET, "nowhere.md").size, 0);
});

test("the sub-network draws only those devices", () => {
  const sub = subNetwork(NET, neighbourhood(NET, path("Laptop")));
  const topo = buildTopology(sub, { mode: "tree", nodeSpacing: 140, levelSpacing: 120, showInternet: false, types: TYPES, includeRetired: false });
  assert.deepEqual(topo.nodes.map((n) => n.title).sort(), ["Landing", "Laptop", "Router"]);
  assert.equal(topo.edges.length, 2);
});
