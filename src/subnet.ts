// The subnet calculator: IPv4 and IPv6 in one model. No Obsidian imports.
//
// The rest of the plugin works in IPv4 with 32-bit numbers (ip.ts). An IPv6 address is 128 bits,
// beyond what a JavaScript number holds exactly, so everything here is a BigInt and both versions
// share one code path: an address is a value and a width (32 or 128 bits).
//
// BigInt literals (`1n`) need ES2020 output and the build targets ES2018, so they are written as
// BigInt() calls.

import { ipToInt } from "./ip";

export type IpVersion = 4 | 6;

export interface IpValue {
  version: IpVersion;
  value: bigint;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

export function bitsOf(version: IpVersion): number {
  return version === 4 ? 32 : 128;
}

function allOnes(bits: number): bigint {
  return (ONE << BigInt(bits)) - ONE;
}

/** The netmask for a prefix as a value: prefix ones, then zeros. */
export function maskValue(version: IpVersion, prefix: number): bigint {
  const bits = bitsOf(version);
  return allOnes(bits) ^ allOnes(bits - prefix);
}

// ── Reading and writing addresses ────────────────────────────────────────────

const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/;

/** An IPv6 address → its value, or null. Takes `::` compression, an IPv4 tail (`::ffff:1.2.3.4`),
 *  square brackets and a zone (`fe80::1%eth0`, which is dropped). */
export function parseIpv6(text: string): bigint | null {
  let s = text.trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  s = s.split("%")[0];
  if (!s.includes(":")) return null;

  // An IPv4 tail takes the place of the last two groups: rewritten as them, then read as usual.
  const lastColon = s.lastIndexOf(":");
  const after = s.slice(lastColon + 1);
  if (after.includes(".")) {
    const v4 = ipToInt(after);
    if (v4 === null) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;
  const read = (part: string): number[] | null => {
    if (part === "") return [];
    const groups = part.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!HEX_GROUP.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = read(halves[0]);
  const rest = halves.length === 2 ? read(halves[1]) : [];
  if (head === null || rest === null) return null;

  const given = head.length + rest.length;
  let groups: number[];
  if (halves.length === 2) {
    // "::" stands for at least one group of zeros.
    if (given > 7) return null;
    groups = [...head, ...new Array<number>(8 - given).fill(0), ...rest];
  } else {
    if (given !== 8) return null;
    groups = head;
  }

  let value = ZERO;
  for (const g of groups) value = (value << BigInt(16)) | BigInt(g);
  return value;
}

/** Either version. A bare IPv4 address in dotted quads, or anything IPv6 reads. */
export function parseIp(text: string): IpValue | null {
  const t = text.trim();
  const v4 = ipToInt(t);
  if (v4 !== null) return { version: 4, value: BigInt(v4) };
  const v6 = parseIpv6(t);
  return v6 === null ? null : { version: 6, value: v6 };
}

function groupsOf(value: bigint): number[] {
  const out: number[] = [];
  for (let i = 7; i >= 0; i--) out.push(Number((value >> BigInt(i * 16)) & BigInt(0xffff)));
  return out;
}

/** All eight groups, four digits each: `2001:0db8:0000:…`. */
export function expandIpv6(value: bigint): string {
  return groupsOf(value)
    .map((g) => g.toString(16).padStart(4, "0"))
    .join(":");
}

/**
 * The canonical short form (RFC 5952): lower case, no leading zeros, the longest run of two or
 * more zero groups written as `::` (the first, when two runs tie). An IPv4-mapped address keeps
 * its dotted tail, as the RFC recommends.
 */
export function compressIpv6(value: bigint): string {
  const groups = groupsOf(value);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const v4 = Number(value & BigInt(0xffffffff));
    return `::ffff:${[(v4 >>> 24) & 255, (v4 >>> 16) & 255, (v4 >>> 8) & 255, v4 & 255].join(".")}`;
  }
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(":");
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLen).join(":");
  return `${left}::${right}`;
}

export function formatIp(ip: IpValue): string {
  if (ip.version === 6) return compressIpv6(ip.value);
  const n = Number(ip.value);
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

function v4(value: bigint): string {
  return formatIp({ version: 4, value });
}

// ── Reading what was typed ───────────────────────────────────────────────────

export interface SubnetInput {
  address: IpValue;
  prefix: number;
  /** True when no prefix was typed, so a single host (/32 or /128) is assumed. */
  assumedPrefix: boolean;
  /** Set when a Cisco wildcard (`0.0.0.255`) was typed where a mask goes, and read as one. */
  fromWildcard: boolean;
}

export type ParseResult = { ok: true; input: SubnetInput } | { ok: false; error: string };

/** A dotted mask → prefix length, or null when its ones and zeros aren't contiguous. */
function maskBitsToPrefix(mask: number): number | null {
  const inverted = ~mask >>> 0;
  if (((inverted + 1) & inverted) >>> 0) return null;
  let prefix = 0;
  for (let i = 31; i >= 0 && (mask >>> i) & 1; i--) prefix++;
  return prefix;
}

/**
 * What can be typed into the calculator:
 * `192.168.1.10/24`, `192.168.1.10 /24`, `192.168.1.10 255.255.255.0`, `10.0.0.0 0.0.255.255`
 * (a Cisco wildcard), `2001:db8::1/64`, `[fe80::1%eth0]/64`, or a bare address (one host).
 */
export function parseSubnetInput(text: string): ParseResult {
  const t = text.trim();
  if (!t) return { ok: false, error: "Type an address, such as 192.168.1.10/24 or 2001:db8::/48." };

  const slash = /^(.+?)\s*\/\s*(\S+)$/.exec(t);
  const spaced = /^(\S+)\s+(\S+)$/.exec(t);
  const addrText = slash ? slash[1] : spaced ? spaced[1] : t;
  const address = parseIp(addrText);
  if (!address) return { ok: false, error: `“${addrText}” isn't an IPv4 or IPv6 address.` };
  const bits = bitsOf(address.version);

  if (slash || spaced) {
    const after = (slash ? slash[2] : (spaced as RegExpExecArray)[2]).replace(/^\//, "");
    if (/^\d{1,3}$/.test(after)) {
      const prefix = Number(after);
      if (prefix > bits) return { ok: false, error: `An IPv${address.version} prefix is 0 to ${bits}; /${prefix} is too long.` };
      return { ok: true, input: { address, prefix, assumedPrefix: false, fromWildcard: false } };
    }
    if (address.version === 4) {
      const mask = ipToInt(after);
      if (mask !== null) {
        const asMask = maskBitsToPrefix(mask);
        if (asMask !== null) return { ok: true, input: { address, prefix: asMask, assumedPrefix: false, fromWildcard: false } };
        const asWildcard = maskBitsToPrefix(~mask >>> 0);
        if (asWildcard !== null) return { ok: true, input: { address, prefix: asWildcard, assumedPrefix: false, fromWildcard: true } };
        return { ok: false, error: `${after} isn't a netmask: its ones and zeros aren't in one block each.` };
      }
    }
    return { ok: false, error: `“${after}” isn't a prefix${address.version === 4 ? " or a netmask" : ""}.` };
  }
  return { ok: true, input: { address, prefix: bits, assumedPrefix: true, fromWildcard: false } };
}

// ── What kind of address ─────────────────────────────────────────────────────

interface Block {
  network: IpValue;
  prefix: number;
  label: string;
}

const block = (cidr: string, label: string): Block => {
  const [a, p] = cidr.split("/");
  return { network: parseIp(a) as IpValue, prefix: Number(p), label };
};

// The special-purpose registries (IANA, RFC 6890 and later). Checked most specific first.
const BLOCKS: Block[] = [
  block("0.0.0.0/8", "This network (RFC 791)"),
  block("10.0.0.0/8", "Private (RFC 1918)"),
  block("100.64.0.0/10", "Shared address space, carrier-grade NAT (RFC 6598)"),
  block("127.0.0.0/8", "Loopback"),
  block("169.254.0.0/16", "Link-local (APIPA)"),
  block("172.16.0.0/12", "Private (RFC 1918)"),
  block("192.0.0.0/24", "IETF protocol assignments"),
  block("192.0.2.0/24", "Documentation (TEST-NET-1)"),
  block("192.88.99.0/24", "6to4 relay anycast (deprecated)"),
  block("192.168.0.0/16", "Private (RFC 1918)"),
  block("198.18.0.0/15", "Benchmarking (RFC 2544)"),
  block("198.51.100.0/24", "Documentation (TEST-NET-2)"),
  block("203.0.113.0/24", "Documentation (TEST-NET-3)"),
  block("224.0.0.0/4", "Multicast"),
  block("240.0.0.0/4", "Reserved"),
  block("255.255.255.255/32", "Limited broadcast"),
  block("::/128", "Unspecified"),
  block("::1/128", "Loopback"),
  block("::ffff:0:0/96", "IPv4-mapped"),
  block("64:ff9b::/96", "NAT64 (RFC 6052)"),
  block("100::/64", "Discard-only (RFC 6666)"),
  block("2001::/32", "Teredo"),
  block("2001:db8::/32", "Documentation (RFC 3849)"),
  block("2002::/16", "6to4"),
  block("3fff::/20", "Documentation (RFC 9637)"),
  block("fc00::/7", "Unique local (ULA)"),
  block("fe80::/10", "Link-local"),
  block("ff00::/8", "Multicast"),
  block("2000::/3", "Global unicast"),
].sort((a, b) => b.prefix - a.prefix);

function contains(outer: Block, ip: IpValue): boolean {
  if (outer.network.version !== ip.version) return false;
  const mask = maskValue(ip.version, outer.prefix);
  return (ip.value & mask) === outer.network.value;
}

/** What an address is: private, documentation, link-local… Public IPv4 is “Public”. */
export function addressKind(ip: IpValue): string {
  const hit = BLOCKS.find((b) => contains(b, ip));
  if (hit) return hit.label;
  return ip.version === 4 ? "Public" : "Reserved by the IETF";
}

/** The old classful class of an IPv4 address, which exam questions still ask about. */
export function ipv4Class(value: bigint): "A" | "B" | "C" | "D" | "E" {
  const first = Number(value >> BigInt(24));
  if (first < 128) return "A";
  if (first < 192) return "B";
  if (first < 224) return "C";
  if (first < 240) return "D";
  return "E";
}

// ── The calculation ──────────────────────────────────────────────────────────

export interface SubnetInfo {
  version: IpVersion;
  prefix: number;
  /** The address typed, written canonically. */
  address: string;
  /** The subnet in CIDR form, e.g. `192.168.1.0/24`. */
  cidr: string;
  network: string;
  /** The last address in the subnet: IPv4's broadcast address; IPv6 has none. */
  last: string;
  /** IPv4 only. */
  netmask: string | null;
  wildcard: string | null;
  broadcast: string | null;
  /** The first and last addresses a host may use, or null for a /32 or /128. */
  firstHost: string | null;
  lastHost: string | null;
  total: bigint;
  /** IPv4: total less the network and broadcast addresses (a /31 link keeps both, RFC 3021).
   *  IPv6 has no broadcast address, so every address counts. */
  usable: bigint;
  /** True when the address typed is a host inside the subnet rather than its network address. */
  isHost: boolean;
  kind: string;
  ipClass: "A" | "B" | "C" | "D" | "E" | null;
  /** IPv6 only: all 32 hex digits. */
  expanded: string | null;
  /** IPv6 only, prefix 64 or shorter: how many /64 LANs fit. */
  lans64: bigint | null;
  /** The reverse DNS zone; `exact` is false when the prefix isn't on an octet (IPv4) or nibble
   *  (IPv6) boundary, so the zone shown is the smallest one that holds the whole subnet. */
  reverse: { zone: string; exact: boolean };
  /** IPv4 only: the address in binary, 32 characters, for drawing the network/host split. */
  binary: string | null;
  maskBinary: string | null;
}

function reverseZone(version: IpVersion, network: bigint, prefix: number): { zone: string; exact: boolean } {
  if (version === 4) {
    const octets = Math.floor(prefix / 8);
    const parts: number[] = [];
    for (let i = 0; i < octets; i++) parts.push(Number((network >> BigInt(24 - i * 8)) & BigInt(255)));
    return { zone: [...parts.reverse(), "in-addr", "arpa"].join("."), exact: prefix % 8 === 0 };
  }
  const nibbles = Math.floor(prefix / 4);
  const hex = network.toString(16).padStart(32, "0").slice(0, nibbles).split("");
  return { zone: [...hex.reverse(), "ip6", "arpa"].join("."), exact: prefix % 4 === 0 };
}

function binary32(value: bigint): string {
  return value.toString(2).padStart(32, "0");
}

export function calcSubnet(input: SubnetInput): SubnetInfo {
  const { address, prefix } = input;
  const { version } = address;
  const bits = bitsOf(version);
  const mask = maskValue(version, prefix);
  const network = address.value & mask;
  const last = network | (allOnes(bits) ^ mask);
  const total = ONE << BigInt(bits - prefix);
  const fmt = (v: bigint): string => formatIp({ version, value: v });

  let usable = total;
  let firstHost: string | null = null;
  let lastHost: string | null = null;
  if (version === 4) {
    if (prefix <= 30) {
      usable = total - TWO;
      firstHost = fmt(network + ONE);
      lastHost = fmt(last - ONE);
    } else if (prefix === 31) {
      firstHost = fmt(network);
      lastHost = fmt(last);
    }
  } else if (prefix < 128) {
    firstHost = fmt(network);
    lastHost = fmt(last);
  }

  return {
    version,
    prefix,
    address: fmt(address.value),
    cidr: `${fmt(network)}/${prefix}`,
    network: fmt(network),
    last: fmt(last),
    netmask: version === 4 ? v4(mask) : null,
    wildcard: version === 4 ? v4(allOnes(32) ^ mask) : null,
    broadcast: version === 4 && prefix <= 30 ? v4(last) : null,
    firstHost,
    lastHost,
    total,
    usable,
    isHost: address.value !== network,
    kind: addressKind(address),
    ipClass: version === 4 ? ipv4Class(address.value) : null,
    expanded: version === 6 ? expandIpv6(address.value) : null,
    lans64: version === 6 && prefix <= 64 ? ONE << BigInt(64 - prefix) : null,
    reverse: reverseZone(version, network, prefix),
    binary: version === 4 ? binary32(address.value) : null,
    maskBinary: version === 4 ? binary32(mask) : null,
  };
}

/** The whole job from a typed line: the answer, or why there isn't one. */
export function calculate(text: string): { ok: true; info: SubnetInfo; input: SubnetInput } | { ok: false; error: string } {
  const parsed = parseSubnetInput(text);
  if (!parsed.ok) return parsed;
  return { ok: true, info: calcSubnet(parsed.input), input: parsed.input };
}

// ── Splitting and sizing ─────────────────────────────────────────────────────

export interface SplitRow {
  cidr: string;
  network: string;
  /** IPv4: the first and last host; IPv6: the first and last address. */
  first: string | null;
  last: string | null;
  /** IPv4 only. */
  broadcast: string | null;
}

export interface Split {
  newPrefix: number;
  /** How many subnets the split makes in all. */
  count: bigint;
  /** Usable hosts in each (see SubnetInfo.usable). */
  eachUsable: bigint;
  /** The first `limit` of them. */
  rows: SplitRow[];
  truncated: boolean;
}

/** Cuts a subnet into equal smaller ones, listing the first `limit`. */
export function splitSubnet(input: SubnetInput, newPrefix: number, limit = 256): Split | null {
  const { version } = input.address;
  const bits = bitsOf(version);
  if (!Number.isInteger(newPrefix) || newPrefix <= input.prefix || newPrefix > bits) return null;
  const base = input.address.value & maskValue(version, input.prefix);
  const step = ONE << BigInt(bits - newPrefix);
  const count = ONE << BigInt(newPrefix - input.prefix);
  const shown = count < BigInt(limit) ? Number(count) : limit;
  const rows: SplitRow[] = [];
  let each = ZERO;
  for (let i = 0; i < shown; i++) {
    const info = calcSubnet({ address: { version, value: base + step * BigInt(i) }, prefix: newPrefix, assumedPrefix: false, fromWildcard: false });
    each = info.usable;
    rows.push({ cidr: info.cidr, network: info.network, first: info.firstHost, last: info.lastHost, broadcast: info.broadcast });
  }
  return { newPrefix, count, eachUsable: each, rows, truncated: count > BigInt(shown) };
}

/** The longest prefix (smallest subnet) with room for this many hosts, or null if none has. */
export function prefixForHosts(hosts: number, version: IpVersion): number | null {
  if (!Number.isFinite(hosts) || hosts < 1) return null;
  const bits = bitsOf(version);
  const want = BigInt(Math.ceil(hosts));
  for (let prefix = bits; prefix >= 0; prefix--) {
    const total = ONE << BigInt(bits - prefix);
    let usable = total;
    if (version === 4) usable = prefix <= 30 ? total - TWO : prefix === 31 ? TWO : ONE;
    if (usable >= want) return prefix;
  }
  return null;
}

/** A count for people: `65,536`, or `2^64 (18,446,744,073,709,551,616)` once it's huge, and just
 *  `2^96` past the point where the digits stop meaning anything. `short` drops the digits from
 *  every power of two that size, for labels that must fit a phone. */
export function formatCount(n: bigint, short = false): string {
  const digits = n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (n < BigInt(1000000000) || n & (n - ONE)) return digits;
  const power = n.toString(2).length - 1;
  return power > 64 || short ? `2^${power}` : `2^${power} (${digits})`;
}
