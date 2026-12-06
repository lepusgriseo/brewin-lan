import { test } from "node:test";
import assert from "node:assert/strict";
import { hitDetail, hitTitle, searchNetwork } from "../src/search";
import { NET } from "./fixtures";

const titles = (q: string) => searchNetwork(NET, q).map(hitTitle);

test("names, addresses and MACs typed any way", () => {
  assert.equal(titles("laptop")[0], "Laptop");
  assert.deepEqual(titles("192.168.0.7"), ["Laptop", "Phone", "192.168.0.7"]);
  assert.equal(titles("BBBB.BB00.0071")[0], "Phone");
  assert.equal(titles("bb-bb-bb-00-00-70")[0], "Laptop");
  assert.equal(hitDetail(searchNetwork(NET, "bb:bb:bb:00:00:70")[0]), "MAC: bb:bb:bb:00:00:70");
});

test("segments by name, CIDR or VLAN id", () => {
  assert.ok(titles("iot").includes("VLAN 20 · IoT"));
  assert.ok(titles("20").includes("VLAN 20 · IoT"));
  assert.ok(titles("10.0.0.0/24").includes("Lab link"));
});

test("an address nobody holds says where it's free", () => {
  const [hit] = searchNetwork(NET, "192.168.0.99");
  assert.equal(hit.kind, "free");
  assert.equal(hitDetail(hit), "Free on Home LAN, inside the DHCP pool");
  assert.equal(searchNetwork(NET, "192.168.0.42")[0].kind, "device");
  assert.deepEqual(searchNetwork(NET, "  "), []);
});
