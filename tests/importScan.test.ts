import { test } from "node:test";
import assert from "node:assert/strict";
import { guessType, matchScan, parseScan, proposedTitle } from "../src/importScan";
import { NET } from "./fixtures";

test("dnsmasq leases: expiry, MAC, address, name", () => {
  const hosts = parseScan("1733488800 aa:aa:aa:00:00:02 192.168.0.2 landing 01:aa\n1733488801 cc:cc:cc:00:00:80 192.168.0.80 * *\n");
  assert.deepEqual(hosts.map((h) => [h.ip, h.mac, h.hostname, h.source]), [
    ["192.168.0.2", "aa:aa:aa:00:00:02", "landing", "lease"],
    ["192.168.0.80", "cc:cc:cc:00:00:80", null, "lease"],
  ]);
});

test("ISC dhcpd lease blocks", () => {
  const text = 'lease 192.168.0.81 {\n  starts 4 2026/12/03 10:00:00;\n  hardware ethernet dd:dd:dd:00:00:81;\n  client-hostname "kitchen-tablet";\n}\n';
  assert.deepEqual(parseScan(text).map((h) => [h.ip, h.mac, h.hostname]), [["192.168.0.81", "dd:dd:dd:00:00:81", "kitchen-tablet"]]);
});

test("nmap normal output keeps the vendor; grepable output too", () => {
  const normal = [
    "Nmap scan report for router.lan (192.168.0.1)",
    "Host is up (0.0020s latency).",
    "MAC Address: AA:AA:AA:00:00:01 (Sky UK)",
    "Nmap scan report for 192.168.0.90",
    "MAC Address: EE:EE:EE:00:00:90 (Raspberry Pi Trading)",
  ].join("\n");
  const hosts = parseScan(normal);
  assert.deepEqual(hosts.map((h) => [h.ip, h.mac, h.hostname, h.vendor]), [
    ["192.168.0.1", "aa:aa:aa:00:00:01", "router.lan", "Sky UK"],
    ["192.168.0.90", "ee:ee:ee:00:00:90", null, "Raspberry Pi Trading"],
  ]);
  assert.equal(guessType(hosts[1]), "sbc");
  assert.equal(proposedTitle(hosts[1]), "Raspberry 90");
  assert.equal(proposedTitle(hosts[0]), "router");
  const grep = parseScan("# Nmap 7.95 scan\nHost: 192.168.0.70 (laptop)\tStatus: Up\nHost: 192.168.0.91 ()\tStatus: Up\n");
  assert.deepEqual(grep.map((h) => [h.ip, h.hostname]), [["192.168.0.70", "laptop"], ["192.168.0.91", null]]);
});

test("a router's client table, copied: one host per row, the same MAC once", () => {
  const text = "Name\tIP address\tMAC\nLiving-Room-TV\t192.168.0.95\tFF-FF-FF-00-00-95\tWireless\nLiving-Room-TV\t192.168.0.95\tff:ff:ff:00:00:95\n";
  assert.deepEqual(parseScan(text).map((h) => [h.ip, h.mac, h.hostname]), [["192.168.0.95", "ff:ff:ff:00:00:95", "Living-Room-TV"]]);
});

test("matched against the notes: MAC first, then address; what changed is said", () => {
  const hosts = parseScan(
    [
      "1733488800 aa:aa:aa:00:00:02 192.168.0.2 landing *", // known, same
      "1733488800 bb:bb:bb:00:00:70 192.168.0.77 laptop *", // known by MAC, moved
      "1733488800 99:99:99:00:00:71 192.168.0.71 phone *", // known by address, other MAC
      "1733488800 cc:cc:cc:00:00:80 192.168.0.80 newbox *", // new
    ].join("\n")
  );
  const m = matchScan(hosts, NET);
  assert.deepEqual(m.map((x) => [x.kind, x.kind === "known" ? x.device.title : x.host.hostname, x.kind === "known" ? x.changed : []]), [
    ["known", "Landing", []],
    ["known", "Phone", ["a different MAC (99:99:99:00:00:71)"]],
    ["known", "Laptop", ["address 192.168.0.70 → 192.168.0.77"]],
    ["new", "newbox", []],
  ]);
});
