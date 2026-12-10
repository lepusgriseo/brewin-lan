import { test } from "node:test";
import assert from "node:assert/strict";

import {
  addressKind,
  calculate,
  calcSubnet,
  compressIpv6,
  expandIpv6,
  formatCount,
  parseIp,
  parseIpv6,
  parseSubnetInput,
  prefixForHosts,
  splitSubnet,
  SubnetInput,
} from "../src/subnet";

function info(text: string) {
  const r = calculate(text);
  if (!r.ok) throw new Error(r.error);
  return r.info;
}

function input(text: string): SubnetInput {
  const r = parseSubnetInput(text);
  if (!r.ok) throw new Error(r.error);
  return r.input;
}

test("IPv4: a host inside a /22 (the figures ipcalc gives)", () => {
  const i = info("172.16.5.77/22");
  assert.equal(i.cidr, "172.16.4.0/22");
  assert.equal(i.netmask, "255.255.252.0");
  assert.equal(i.wildcard, "0.0.3.255");
  assert.equal(i.broadcast, "172.16.7.255");
  assert.equal(i.firstHost, "172.16.4.1");
  assert.equal(i.lastHost, "172.16.7.254");
  assert.equal(i.total, BigInt(1024));
  assert.equal(i.usable, BigInt(1022));
  assert.equal(i.isHost, true);
  assert.equal(i.kind, "Private (RFC 1918)");
  assert.equal(i.ipClass, "B");
  assert.equal(i.binary, "10101100000100000000010101001101");
  assert.equal(i.maskBinary, "11111111111111111111110000000000");
});

test("IPv4: /31 links keep both addresses, /32 is one host, /0 is everything", () => {
  const link = info("10.0.0.0/31");
  assert.equal(link.usable, BigInt(2));
  assert.equal(link.firstHost, "10.0.0.0");
  assert.equal(link.lastHost, "10.0.0.1");
  assert.equal(link.broadcast, null);
  const host = info("10.0.0.9/32");
  assert.equal(host.usable, BigInt(1));
  assert.equal(host.firstHost, null);
  const all = info("0.0.0.0/0");
  assert.equal(all.netmask, "0.0.0.0");
  assert.equal(all.last, "255.255.255.255");
  assert.equal(all.usable, BigInt(4294967294));
});

test("IPv4 input: a mask, a Cisco wildcard, spaces, or no prefix at all", () => {
  assert.equal(input("192.168.1.10 255.255.255.0").prefix, 24);
  const wild = input("10.1.0.0 0.0.255.255");
  assert.equal(wild.prefix, 16);
  assert.equal(wild.fromWildcard, true);
  assert.equal(input("192.168.1.10 / 26").prefix, 26);
  const bare = input("192.168.1.10");
  assert.equal(bare.prefix, 32);
  assert.equal(bare.assumedPrefix, true);
});

test("bad input says what's wrong", () => {
  const cases: [string, RegExp][] = [
    ["", /Type an address/],
    ["192.168.1.300/24", /isn't an IPv4 or IPv6/],
    ["10.0.0.0/33", /0 to 32/],
    ["10.0.0.0 255.0.255.0", /isn't a netmask/],
    ["2001:db8::/129", /0 to 128/],
    ["2001:db8::/ffff::", /isn't a prefix\.$/],
    ["1:2:3:4:5:6:7:8:9", /isn't an IPv4 or IPv6/],
    ["1::2::3", /isn't an IPv4 or IPv6/],
  ];
  for (const [text, err] of cases) {
    const r = parseSubnetInput(text);
    assert.equal(r.ok, false, text);
    if (!r.ok) assert.match(r.error, err, text);
  }
});

test("IPv6 parsing: compression, IPv4 tails, brackets and zones", () => {
  assert.equal(parseIpv6("::"), BigInt(0));
  assert.equal(parseIpv6("::1"), BigInt(1));
  assert.equal(expandIpv6(parseIpv6("2001:db8::1") as bigint), "2001:0db8:0000:0000:0000:0000:0000:0001");
  assert.equal(expandIpv6(parseIpv6("::ffff:192.0.2.1") as bigint), "0000:0000:0000:0000:0000:ffff:c000:0201");
  assert.equal(expandIpv6(parseIpv6("64:ff9b::198.51.100.7") as bigint), "0064:ff9b:0000:0000:0000:0000:c633:6407");
  assert.equal(expandIpv6(parseIpv6("1:2:3:4:5:6:1.2.3.4") as bigint), "0001:0002:0003:0004:0005:0006:0102:0304");
  assert.equal(parseIpv6("[fe80::1%eth0]"), parseIpv6("fe80::1"));
  assert.equal(parseIpv6("1:2:3:4:5:6:7"), null);
  assert.equal(parseIpv6("1:2:3:4:5:6:7:8::"), null);
  assert.equal(parseIpv6("12345::"), null);
  assert.equal(parseIp("10.0.0.1")?.version, 4);
});

test("IPv6 is written the RFC 5952 way", () => {
  const c = (t: string) => compressIpv6(parseIpv6(t) as bigint);
  assert.equal(c("2001:0DB8:0000:0000:0000:0000:0000:0001"), "2001:db8::1");
  assert.equal(c("2001:db8:0:0:1:0:0:1"), "2001:db8::1:0:0:1"); // ties: the first run
  assert.equal(c("2001:db8:0:1:1:1:1:1"), "2001:db8:0:1:1:1:1:1"); // one zero group stays
  assert.equal(c("2001:0:0:1:0:0:0:1"), "2001:0:0:1::1"); // the longer run wins
  assert.equal(c("0:0:0:0:0:0:0:0"), "::");
  assert.equal(c("fe80:0:0:0:0:0:0:0"), "fe80::");
  assert.equal(c("::ffff:c000:201"), "::ffff:192.0.2.1");
});

test("IPv6: a /48 (the figures ipcalc gives)", () => {
  const i = info("2001:db8:abcd:12::1/48");
  assert.equal(i.address, "2001:db8:abcd:12::1");
  assert.equal(i.cidr, "2001:db8:abcd::/48");
  assert.equal(i.last, "2001:db8:abcd:ffff:ffff:ffff:ffff:ffff");
  assert.equal(i.total, BigInt("1208925819614629174706176"));
  assert.equal(i.usable, i.total);
  assert.equal(i.lans64, BigInt(65536));
  assert.equal(i.kind, "Documentation (RFC 3849)");
  assert.equal(i.netmask, null);
  assert.equal(i.ipClass, null);
  assert.deepEqual(i.reverse, { zone: "d.c.b.a.8.b.d.0.1.0.0.2.ip6.arpa", exact: true });
});

test("reverse zones: exact on a boundary, the enclosing zone off one", () => {
  assert.deepEqual(info("192.168.1.0/24").reverse, { zone: "1.168.192.in-addr.arpa", exact: true });
  assert.deepEqual(info("10.20.0.0/14").reverse, { zone: "10.in-addr.arpa", exact: false });
  assert.deepEqual(info("2001:db8::/34").reverse, { zone: "8.b.d.0.1.0.0.2.ip6.arpa", exact: false });
});

test("address kinds: most specific block wins", () => {
  const k = (t: string) => addressKind(parseIp(t) as NonNullable<ReturnType<typeof parseIp>>);
  assert.equal(k("100.72.1.1"), "Shared address space, carrier-grade NAT (RFC 6598)");
  assert.equal(k("169.254.10.1"), "Link-local (APIPA)");
  assert.equal(k("8.8.8.8"), "Public");
  assert.equal(k("239.1.1.1"), "Multicast");
  assert.equal(k("fd12:3456::1"), "Unique local (ULA)");
  assert.equal(k("fe80::1"), "Link-local");
  assert.equal(k("2a00:1450::1"), "Global unicast");
  assert.equal(k("2001:db8::1"), "Documentation (RFC 3849)"); // inside 2000::/3 and 2001::/32 too
  assert.equal(k("::1"), "Loopback");
  assert.equal(k("4000::1"), "Reserved by the IETF");
});

test("splitting: equal subnets, listed from the start, capped", () => {
  const s = splitSubnet(input("192.168.10.77/24"), 26);
  assert.ok(s);
  assert.equal(s.count, BigInt(4));
  assert.equal(s.eachUsable, BigInt(62));
  assert.deepEqual(s.rows.map((r) => r.cidr), ["192.168.10.0/26", "192.168.10.64/26", "192.168.10.128/26", "192.168.10.192/26"]);
  assert.equal(s.rows[1].first, "192.168.10.65");
  assert.equal(s.rows[1].broadcast, "192.168.10.127");
  assert.equal(s.truncated, false);

  const v6 = splitSubnet(input("2001:db8:abcd::/48"), 64, 3);
  assert.ok(v6);
  assert.equal(v6.count, BigInt(65536));
  assert.deepEqual(v6.rows.map((r) => r.cidr), ["2001:db8:abcd::/64", "2001:db8:abcd:1::/64", "2001:db8:abcd:2::/64"]);
  assert.equal(v6.truncated, true);

  assert.equal(splitSubnet(input("10.0.0.0/24"), 24), null);
  assert.equal(splitSubnet(input("10.0.0.0/24"), 33), null);
});

test("hosts needed → the smallest subnet that fits", () => {
  assert.equal(prefixForHosts(50, 4), 26);
  assert.equal(prefixForHosts(62, 4), 26);
  assert.equal(prefixForHosts(63, 4), 25);
  assert.equal(prefixForHosts(2, 4), 31);
  assert.equal(prefixForHosts(1, 4), 32);
  assert.equal(prefixForHosts(500, 6), 119);
  assert.equal(prefixForHosts(0, 4), null);
  assert.equal(prefixForHosts(5e9, 4), null);
});

test("counts read naturally at every size", () => {
  assert.equal(formatCount(BigInt(1022)), "1,022");
  assert.equal(formatCount(BigInt(4294967296)), "2^32 (4,294,967,296)");
  assert.equal(formatCount(BigInt(4294967294)), "4,294,967,294");
  assert.equal(formatCount(BigInt(1) << BigInt(80)), "2^80");
  assert.equal(formatCount(BigInt(4294967296), true), "2^32");
  assert.equal(formatCount(BigInt(65536), true), "65,536");
});

test("calcSubnet takes a parsed input directly", () => {
  const i = calcSubnet({ address: parseIp("10.9.8.7") as NonNullable<ReturnType<typeof parseIp>>, prefix: 8, assumedPrefix: false, fromWildcard: false });
  assert.equal(i.cidr, "10.0.0.0/8");
  assert.equal(i.ipClass, "A");
});
