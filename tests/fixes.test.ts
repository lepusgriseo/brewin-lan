import { test } from "node:test";
import assert from "node:assert/strict";
import { findIssues } from "../src/health";
import { buildNetwork } from "../src/network";
import { DEVICES, SEGMENTS, TYPES, device, segment } from "./fixtures";

const issuesOf = (extra: ReturnType<typeof device>[], segs = SEGMENTS) => findIssues(buildNetwork([...DEVICES, ...extra], segs), { types: TYPES });
const fixOf = (issues: ReturnType<typeof issuesOf>, code: string, title?: string) =>
  issues.find((i) => i.code === code && (!title || i.message.includes(title)))?.fix;

test("a static address in the pool: reserve it when the MAC is known, else move it", () => {
  const issues = issuesOf([
    device("Printer", { device: "printer", ip: "192.168.0.80/24", mac: "cc:cc:cc:00:00:80", assign: "static", uplink: "[[Landing]]" }),
    device("Telly", { device: "tv", ip: "192.168.0.81/24", assign: "static", uplink: "[[Landing]]" }),
  ]);
  assert.deepEqual(fixOf(issues, "static-in-pool", "Printer"), {
    kind: "assign",
    path: "Network/Devices/Printer.md",
    assign: "reserved",
    label: "Reserve 192.168.0.80 for cc:cc:cc:00:00:80",
  });
  const move = fixOf(issues, "static-in-pool", "Telly");
  assert.equal(move?.kind, "address");
  assert.equal(move?.kind === "address" && move.cidr, "192.168.0.254/24");
});

test("a duplicate address moves the second holder; a wrong prefix takes the segment's", () => {
  const issues = issuesOf([device("Clash", { device: "server", ip: "192.168.0.9/16", mac: "dd:dd:dd:00:00:01", assign: "static", uplink: "[[SW1]]" })]);
  const dup = fixOf(issues, "duplicate-ip");
  assert.equal(dup?.kind, "address");
  assert.ok(dup?.label.startsWith("Move "));
  assert.deepEqual(fixOf(issues, "prefix-mismatch", "Clash"), { kind: "address", path: "Network/Devices/Clash.md", cidr: "192.168.0.9/24", label: "Use /24" });
});

test("rules, gateways and patch panels", () => {
  const segs = [...SEGMENTS.slice(0, 2), segment("Lab link", { name: "Lab link", cidr: "10.0.0.0/24", gateway: "10.0.0.254", deny: ["Lab"] })];
  const issues = issuesOf([device("Desk", { device: "desktop", ip: "192.168.0.30/24", uplink: "[[SW1]]", patch: "[[Patch Q]]", patch_port: 2 })], segs);
  assert.deepEqual(fixOf(issues, "rule-unknown-target"), { kind: "drop-rule", path: "Network/Segments/Lab link.md", name: "Lab", label: 'Take "Lab" out of the rules' });
  assert.deepEqual(fixOf(issues, "gateway-undocumented"), { kind: "new-device", title: "Lab link gateway", type: "router", ip: "10.0.0.254", prefix: 24, label: "Add a note for 10.0.0.254" });
  assert.equal(fixOf(issues, "patch-unknown")?.label, "Add a note for Patch Q");
  // Issues with no single obvious change carry no fix.
  assert.equal(fixOf(issues, "no-mac"), undefined);
});
