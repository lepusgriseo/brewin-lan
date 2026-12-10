// The Ethernet catalogue: every connector a port can present and every IEEE 802.3 physical layer
// (plus the common multi-source-agreement optics) a port can run, so the port window can offer
// them as choices instead of free text. Pure — no Obsidian imports.
//
// Backplane PHYs (KR, KX) are left out: they never meet a cable, so no documented port runs one.

export type Medium = "copper" | "fibre";

/** What kind of thing the connector is, which decides which standards can live in it. */
export type ConnectorKind = "jack" | "cage" | "fibre" | "cable";

export interface Connector {
  id: string;
  kind: ConnectorKind;
  /** What it presents when nothing else is said. A cage is read as optical (it usually holds an optic). */
  medium: Medium;
  /** The speed sets usual for it, written as people write them, most common first. */
  sets: string[];
  hint: string;
}

const MB = 1;
const GB = 1000;

/** Every connector a port can present, grouped by kind in this order. */
export const CONNECTORS: Connector[] = [
  // Copper jacks
  { id: "RJ45", kind: "jack", medium: "copper", hint: "twisted pair, 10M to 40G", sets: ["10M/100M/1G", "100M/1G", "1G", "100M/1G/2.5G", "1G/2.5G", "100M/1G/2.5G/5G", "100M/1G/2.5G/5G/10G", "1G/2.5G/5G/10G", "1G/10G", "100M/1G/10G", "10G", "10M/100M", "100M", "10M", "25G", "40G"] },
  { id: "M12", kind: "jack", medium: "copper", hint: "industrial: D-coded 100M, X-coded to 10G", sets: ["10M/100M", "10M/100M/1G", "100M/1G", "1G/2.5G/5G/10G", "10G"] },
  { id: "SPE", kind: "jack", medium: "copper", hint: "single-pair Ethernet (IEC 63171)", sets: ["10M", "100M", "1G"] },
  { id: "BNC", kind: "jack", medium: "copper", hint: "thin coax, 10BASE2", sets: ["10M"] },
  { id: "AUI", kind: "jack", medium: "copper", hint: "thick coax transceiver, 10BASE5", sets: ["10M"] },
  // Module cages
  { id: "GBIC", kind: "cage", medium: "fibre", hint: "1G, the SFP's predecessor", sets: ["1G"] },
  { id: "SFP", kind: "cage", medium: "fibre", hint: "100M or 1G", sets: ["1G", "100M/1G", "100M", "10M/100M/1G"] },
  { id: "SFP+", kind: "cage", medium: "fibre", hint: "10G, takes SFPs at 1G", sets: ["10G", "1G/10G", "1G/2.5G/5G/10G", "2.5G", "1G/2.5G"] },
  { id: "SFP28", kind: "cage", medium: "fibre", hint: "25G, takes SFP+ at 10G", sets: ["25G", "10G/25G", "1G/10G/25G"] },
  { id: "SFP56", kind: "cage", medium: "fibre", hint: "50G", sets: ["50G", "25G/50G"] },
  { id: "SFP112", kind: "cage", medium: "fibre", hint: "100G single lane", sets: ["100G"] },
  { id: "SFP-DD", kind: "cage", medium: "fibre", hint: "double-density SFP, 100G", sets: ["100G", "50G/100G"] },
  { id: "XFP", kind: "cage", medium: "fibre", hint: "10G", sets: ["10G"] },
  { id: "X2", kind: "cage", medium: "fibre", hint: "10G", sets: ["10G"] },
  { id: "XENPAK", kind: "cage", medium: "fibre", hint: "10G", sets: ["10G"] },
  { id: "QSFP+", kind: "cage", medium: "fibre", hint: "40G", sets: ["40G"] },
  { id: "QSFP28", kind: "cage", medium: "fibre", hint: "100G, takes QSFP+ at 40G", sets: ["100G", "40G/100G", "50G/100G"] },
  { id: "QSFP56", kind: "cage", medium: "fibre", hint: "200G", sets: ["200G", "100G/200G"] },
  { id: "QSFP112", kind: "cage", medium: "fibre", hint: "400G", sets: ["400G", "100G/200G/400G"] },
  { id: "QSFP-DD", kind: "cage", medium: "fibre", hint: "400G or 800G, takes QSFP28", sets: ["400G", "100G/400G", "100G/200G/400G", "800G"] },
  { id: "OSFP", kind: "cage", medium: "fibre", hint: "400G or 800G", sets: ["400G", "800G"] },
  { id: "CFP", kind: "cage", medium: "fibre", hint: "100G", sets: ["100G", "40G/100G"] },
  { id: "CFP2", kind: "cage", medium: "fibre", hint: "100G to 400G", sets: ["100G", "200G", "400G"] },
  { id: "CFP4", kind: "cage", medium: "fibre", hint: "100G", sets: ["100G"] },
  { id: "CFP8", kind: "cage", medium: "fibre", hint: "400G", sets: ["400G"] },
  // Fibre connectors (fixed optics, media converters, patch fields)
  { id: "LC", kind: "fibre", medium: "fibre", hint: "small duplex fibre, the usual one", sets: ["1G", "10G", "1G/10G", "100M", "25G", "10G/25G", "40G", "50G", "100G", "200G", "400G"] },
  { id: "SC", kind: "fibre", medium: "fibre", hint: "square push-pull fibre", sets: ["1G", "100M", "10G", "1G/10G"] },
  { id: "ST", kind: "fibre", medium: "fibre", hint: "bayonet fibre, older kit", sets: ["10M", "100M", "1G"] },
  { id: "FC", kind: "fibre", medium: "fibre", hint: "screw-on fibre", sets: ["1G", "10G"] },
  { id: "MT-RJ", kind: "fibre", medium: "fibre", hint: "duplex fibre in one ferrule, older kit", sets: ["100M", "1G"] },
  { id: "E2000", kind: "fibre", medium: "fibre", hint: "shuttered fibre, carrier kit", sets: ["1G", "10G"] },
  { id: "CS", kind: "fibre", medium: "fibre", hint: "very small duplex fibre, 400G/800G", sets: ["400G", "800G"] },
  { id: "SN", kind: "fibre", medium: "fibre", hint: "very small duplex fibre, 400G/800G", sets: ["400G", "800G"] },
  { id: "MPO", kind: "fibre", medium: "fibre", hint: "multi-fibre (MTP), parallel optics", sets: ["40G", "100G", "200G", "400G", "800G"] },
  // A cable instead of an optic, in a cage
  { id: "DAC", kind: "cable", medium: "copper", hint: "direct-attach copper cable", sets: ["10G", "1G", "25G", "40G", "50G", "100G", "200G", "400G", "800G"] },
  { id: "AOC", kind: "cable", medium: "fibre", hint: "active optical cable", sets: ["10G", "25G", "40G", "100G", "200G", "400G", "800G"] },
  { id: "CX4", kind: "cable", medium: "copper", hint: "10GBASE-CX4 twinax, older kit", sets: ["10G"] },
];

export const CONNECTOR_GROUPS: { kind: ConnectorKind; label: string }[] = [
  { kind: "jack", label: "Copper sockets" },
  { kind: "cage", label: "Module cages" },
  { kind: "fibre", label: "Fibre connectors" },
  { kind: "cable", label: "Cables in a cage" },
];

/** Every Ethernet rate there is, in Mbit/s, slowest first. */
export const RATES = [10, 100, 1000, 2500, 5000, 10_000, 25_000, 40_000, 50_000, 100_000, 200_000, 400_000, 800_000];

/** What a standard runs over, which decides its medium and where it can live. */
export type StandardKind = "twisted-pair" | "single-pair" | "coax" | "twinax" | "multimode" | "singlemode";

export interface Standard {
  name: string;
  /** Mbit/s. */
  speed: number;
  kind: StandardKind;
  /** Reach and what it is, in a few words. */
  note: string;
  /** IEEE 802.3, or a multi-source agreement / vendor optic that isn't in 802.3. */
  ieee: boolean;
}

const S = (name: string, speed: number, kind: StandardKind, note: string, ieee = true): Standard => ({ name, speed, kind, note, ieee });

/** IEEE 802.3 physical layers that meet a cable, plus the common non-IEEE optics, by speed. */
export const STANDARDS: Standard[] = [
  // 10 Mbit/s
  S("10BASE5", 10 * MB, "coax", "thick coax, 500 m"),
  S("10BASE2", 10 * MB, "coax", "thin coax, 185 m"),
  S("10BASE-T", 10 * MB, "twisted-pair", "Cat 3, 100 m"),
  S("10BASE-FL", 10 * MB, "multimode", "multimode, 2 km"),
  S("10BASE-T1L", 10 * MB, "single-pair", "single pair, 1 km (industrial)"),
  S("10BASE-T1S", 10 * MB, "single-pair", "single pair, short reach (automotive)"),
  // 100 Mbit/s
  S("100BASE-TX", 100 * MB, "twisted-pair", "Cat 5, 100 m"),
  S("100BASE-FX", 100 * MB, "multimode", "multimode, 2 km"),
  S("100BASE-LX10", 100 * MB, "singlemode", "singlemode, 10 km"),
  S("100BASE-BX10", 100 * MB, "singlemode", "one singlemode fibre, BiDi pair, 10 km"),
  S("100BASE-T1", 100 * MB, "single-pair", "single pair, 15 m (automotive)"),
  // 1 Gbit/s
  S("1000BASE-T", 1 * GB, "twisted-pair", "Cat 5e, 100 m"),
  S("1000BASE-SX", 1 * GB, "multimode", "multimode, 550 m"),
  S("1000BASE-LX", 1 * GB, "singlemode", "singlemode 5 km (multimode 550 m)"),
  S("1000BASE-LX10", 1 * GB, "singlemode", "singlemode, 10 km"),
  S("1000BASE-BX10", 1 * GB, "singlemode", "one singlemode fibre, BiDi pair, 10 km"),
  S("1000BASE-EX", 1 * GB, "singlemode", "singlemode, 40 km", false),
  S("1000BASE-ZX", 1 * GB, "singlemode", "singlemode, 70–80 km", false),
  S("1000BASE-CX", 1 * GB, "twinax", "shielded copper, 25 m"),
  S("1000BASE-T1", 1 * GB, "single-pair", "single pair, 15–40 m (automotive)"),
  // 2.5 and 5 Gbit/s
  S("2.5GBASE-T", 2.5 * GB, "twisted-pair", "Cat 5e, 100 m (NBASE-T)"),
  S("5GBASE-T", 5 * GB, "twisted-pair", "Cat 6, 100 m (NBASE-T)"),
  S("2.5GBASE-T1", 2.5 * GB, "single-pair", "single pair (automotive)"),
  S("5GBASE-T1", 5 * GB, "single-pair", "single pair (automotive)"),
  // 10 Gbit/s
  S("10GBASE-T", 10 * GB, "twisted-pair", "Cat 6a, 100 m"),
  S("10GBASE-SR", 10 * GB, "multimode", "multimode, 300–400 m"),
  S("10GBASE-LRM", 10 * GB, "multimode", "older multimode, 220 m"),
  S("10GBASE-LR", 10 * GB, "singlemode", "singlemode, 10 km"),
  S("10GBASE-ER", 10 * GB, "singlemode", "singlemode, 40 km"),
  S("10GBASE-ZR", 10 * GB, "singlemode", "singlemode, 80 km", false),
  S("10GBASE-BR", 10 * GB, "singlemode", "one singlemode fibre, BiDi pair, 10–40 km"),
  S("10GBASE-CR", 10 * GB, "twinax", "SFP+ direct-attach copper, 7 m", false),
  S("10GBASE-CX4", 10 * GB, "twinax", "CX4 twinax, 15 m"),
  S("10GBASE-T1", 10 * GB, "single-pair", "single pair (automotive)"),
  // 25 Gbit/s
  S("25GBASE-T", 25 * GB, "twisted-pair", "Cat 8, 30 m"),
  S("25GBASE-SR", 25 * GB, "multimode", "multimode, 100 m"),
  S("25GBASE-LR", 25 * GB, "singlemode", "singlemode, 10 km"),
  S("25GBASE-ER", 25 * GB, "singlemode", "singlemode, 30–40 km"),
  S("25GBASE-BR", 25 * GB, "singlemode", "one singlemode fibre, BiDi pair, 10–40 km"),
  S("25GBASE-CR", 25 * GB, "twinax", "SFP28 direct-attach copper, 5 m"),
  // 40 Gbit/s
  S("40GBASE-T", 40 * GB, "twisted-pair", "Cat 8, 30 m"),
  S("40GBASE-SR4", 40 * GB, "multimode", "multimode, 4 pairs (MPO), 100–150 m"),
  S("40GBASE-LR4", 40 * GB, "singlemode", "singlemode, 4 wavelengths, 10 km"),
  S("40GBASE-ER4", 40 * GB, "singlemode", "singlemode, 40 km"),
  S("40GBASE-FR", 40 * GB, "singlemode", "singlemode, one wavelength, 2 km"),
  S("40GBASE-CR4", 40 * GB, "twinax", "QSFP+ direct-attach copper, 7 m"),
  S("40GBASE-SWDM4", 40 * GB, "multimode", "duplex multimode, 4 wavelengths (MSA)", false),
  S("40G SR-BiDi", 40 * GB, "multimode", "duplex multimode BiDi, 100–150 m (vendor)", false),
  // 50 Gbit/s
  S("50GBASE-SR", 50 * GB, "multimode", "multimode, 100 m"),
  S("50GBASE-FR", 50 * GB, "singlemode", "singlemode, 2 km"),
  S("50GBASE-LR", 50 * GB, "singlemode", "singlemode, 10 km"),
  S("50GBASE-ER", 50 * GB, "singlemode", "singlemode, 40 km"),
  S("50GBASE-CR", 50 * GB, "twinax", "direct-attach copper, 3 m"),
  // 100 Gbit/s
  S("100GBASE-SR10", 100 * GB, "multimode", "multimode, 10 pairs, 100–150 m"),
  S("100GBASE-SR4", 100 * GB, "multimode", "multimode, 4 pairs (MPO), 70–100 m"),
  S("100GBASE-SR2", 100 * GB, "multimode", "multimode, 2 pairs, 100 m"),
  S("100GBASE-SR1", 100 * GB, "multimode", "duplex multimode, 100 m"),
  S("100GBASE-VR1", 100 * GB, "multimode", "duplex multimode, 50 m"),
  S("100GBASE-LR4", 100 * GB, "singlemode", "singlemode, 4 wavelengths, 10 km"),
  S("100GBASE-ER4", 100 * GB, "singlemode", "singlemode, 40 km"),
  S("100GBASE-DR", 100 * GB, "singlemode", "singlemode, one wavelength, 500 m"),
  S("100GBASE-FR1", 100 * GB, "singlemode", "singlemode, one wavelength, 2 km"),
  S("100GBASE-LR1", 100 * GB, "singlemode", "singlemode, one wavelength, 10 km"),
  S("100GBASE-ZR", 100 * GB, "singlemode", "singlemode coherent DWDM, 80 km"),
  S("100GBASE-CR4", 100 * GB, "twinax", "QSFP28 direct-attach copper, 5 m"),
  S("100GBASE-CR2", 100 * GB, "twinax", "direct-attach copper, 2 lanes"),
  S("100GBASE-CR1", 100 * GB, "twinax", "direct-attach copper, 1 lane"),
  S("100G-CWDM4", 100 * GB, "singlemode", "duplex singlemode, 4 wavelengths, 2 km (MSA)", false),
  S("100G-PSM4", 100 * GB, "singlemode", "parallel singlemode (MPO), 500 m (MSA)", false),
  S("100G-SWDM4", 100 * GB, "multimode", "duplex multimode, 4 wavelengths (MSA)", false),
  // 200 Gbit/s
  S("200GBASE-SR4", 200 * GB, "multimode", "multimode, 4 pairs, 100 m"),
  S("200GBASE-SR2", 200 * GB, "multimode", "multimode, 2 pairs, 100 m"),
  S("200GBASE-VR2", 200 * GB, "multimode", "multimode, 2 pairs, 50 m"),
  S("200GBASE-DR4", 200 * GB, "singlemode", "parallel singlemode, 500 m"),
  S("200GBASE-FR4", 200 * GB, "singlemode", "singlemode, 4 wavelengths, 2 km"),
  S("200GBASE-LR4", 200 * GB, "singlemode", "singlemode, 4 wavelengths, 10 km"),
  S("200GBASE-ER4", 200 * GB, "singlemode", "singlemode, 40 km"),
  S("200GBASE-CR4", 200 * GB, "twinax", "direct-attach copper, 3 m"),
  // 400 Gbit/s
  S("400GBASE-SR16", 400 * GB, "multimode", "multimode, 16 pairs, 100 m"),
  S("400GBASE-SR8", 400 * GB, "multimode", "multimode, 8 pairs, 100 m"),
  S("400GBASE-SR4.2", 400 * GB, "multimode", "multimode BiDi, 4 pairs, 150 m"),
  S("400GBASE-SR4", 400 * GB, "multimode", "multimode, 4 pairs, 100 m"),
  S("400GBASE-VR4", 400 * GB, "multimode", "multimode, 4 pairs, 50 m"),
  S("400GBASE-DR4", 400 * GB, "singlemode", "parallel singlemode, 500 m"),
  S("400GBASE-FR8", 400 * GB, "singlemode", "singlemode, 8 wavelengths, 2 km"),
  S("400GBASE-LR8", 400 * GB, "singlemode", "singlemode, 8 wavelengths, 10 km"),
  S("400GBASE-ER8", 400 * GB, "singlemode", "singlemode, 40 km"),
  S("400GBASE-FR4", 400 * GB, "singlemode", "singlemode, 4 wavelengths, 2 km"),
  S("400GBASE-LR4-6", 400 * GB, "singlemode", "singlemode, 4 wavelengths, 6 km"),
  S("400GBASE-ZR", 400 * GB, "singlemode", "singlemode coherent DWDM, 80+ km"),
  S("400GBASE-CR4", 400 * GB, "twinax", "direct-attach copper, 2 m"),
  // 800 Gbit/s
  S("800GBASE-SR8", 800 * GB, "multimode", "multimode, 8 pairs, 100 m"),
  S("800GBASE-VR8", 800 * GB, "multimode", "multimode, 8 pairs, 50 m"),
  S("800GBASE-DR8", 800 * GB, "singlemode", "parallel singlemode, 500 m"),
  S("800GBASE-DR8-2", 800 * GB, "singlemode", "parallel singlemode, 2 km"),
  S("800GBASE-CR8", 800 * GB, "twinax", "direct-attach copper, 2 m"),
];

const fold = (s: string): string => s.toLowerCase().replace(/[\s_]+/g, "").replace(/–/g, "-");

/** A connector as written (`sfp+`, `Rj-45`, `mtp`) → its catalogue entry, or null. */
export function findConnector(text: string | null | undefined): Connector | null {
  if (!text) return null;
  const t = fold(text).replace(/^rj-45$/, "rj45").replace(/^mtp$/, "mpo").replace(/^8p8c$/, "rj45");
  return CONNECTORS.find((c) => fold(c.id) === t) ?? null;
}

/** A standard as written (`10gbase-sr`, `1000Base-T`) → its catalogue entry, or null. */
export function findStandard(text: string | null | undefined): Standard | null {
  if (!text) return null;
  const t = fold(text);
  return STANDARDS.find((s) => fold(s.name) === t) ?? null;
}

/** Copper or fibre, from a standard's name. */
export function mediumOfStandard(std: Standard): Medium {
  return std.kind === "multimode" || std.kind === "singlemode" ? "fibre" : "copper";
}

/** The connector's own spelling when it's one we know, otherwise as written. */
export function canonicalConnector(text: string | null): string | null {
  if (!text) return null;
  return findConnector(text)?.id ?? text.trim();
}

/** The standard's own spelling when it's one we know, otherwise as written. */
export function canonicalStandard(text: string | null): string | null {
  if (!text) return null;
  return findStandard(text)?.name ?? text.trim();
}

/** Mbit/s a cage can carry, from its usual sets. */
function cageRates(c: Connector): Set<number> {
  const out = new Set<number>();
  for (const set of c.sets) for (const part of set.split("/")) out.add(rateOf(part));
  return out;
}

function rateOf(token: string): number {
  const m = /^(\d+(?:\.\d+)?)([MG])$/.exec(token.trim());
  if (!m) return NaN;
  return Number(m[1]) * (m[2] === "G" ? GB : MB);
}

/**
 * Whether a standard can run on a port with this connector. A copper SFP or SFP+ module is a real
 * thing (1000BASE-T and 10GBASE-T in a cage), so a cage takes twisted pair up to 10G as well as optics.
 */
export function fits(std: Standard, connector: Connector | null): boolean {
  if (!connector) return true;
  const fibre = std.kind === "multimode" || std.kind === "singlemode";
  switch (connector.kind) {
    case "jack":
      if (connector.id === "RJ45") return std.kind === "twisted-pair";
      if (connector.id === "M12") return std.kind === "twisted-pair" && std.speed <= 10 * GB;
      if (connector.id === "SPE") return std.kind === "single-pair";
      return std.kind === "coax";
    case "fibre":
      return fibre && (connector.id !== "ST" || std.speed <= 1 * GB);
    case "cable":
      if (connector.id === "CX4") return std.name === "10GBASE-CX4";
      if (connector.id === "DAC") return std.kind === "twinax" && std.name !== "10GBASE-CX4";
      return fibre;
    case "cage": {
      const rates = cageRates(connector);
      if (!rates.has(std.speed)) return false;
      if (std.kind === "twisted-pair") return std.speed <= 10 * GB;
      return fibre || (std.kind === "twinax" && std.name !== "10GBASE-CX4");
    }
  }
}

/** The standards a port with this connector can run, grouped by speed, slowest first. */
export function standardsFor(connector: string | null): { speed: number; standards: Standard[] }[] {
  const c = findConnector(connector);
  const out: { speed: number; standards: Standard[] }[] = [];
  for (const rate of RATES) {
    const standards = STANDARDS.filter((s) => s.speed === rate && fits(s, c));
    if (standards.length) out.push({ speed: rate, standards });
  }
  return out;
}

/**
 * The speed choices for a port: the sets usual for its connector (or for the standard's speed),
 * then every single rate, so any standard's speed can always be picked.
 */
export function speedChoices(connector: string | null, standard: string | null): { usual: string[]; every: string[] } {
  const c = findConnector(connector);
  const std = findStandard(standard);
  let usual: string[] = c ? [...c.sets] : [];
  if (std) {
    const own = label(std.speed);
    // The standard's own rate first; then the usual sets that top out at it.
    usual = [own, ...usual.filter((set) => set !== own && rateOf(set.split("/").pop() ?? "") === std.speed)];
  }
  const every = RATES.map(label).filter((r) => !usual.includes(r));
  return { usual: [...new Set(usual)], every };
}

const label = (mbps: number): string => (mbps >= GB ? `${Math.round((mbps / GB) * 100) / 100}G` : `${mbps}M`);

/**
 * Which family of optic a standard is, for whether two ends can see each other: multimode and
 * singlemode optics never link, and a copper cable only meets its own kind.
 */
export function opticFamily(std: Standard): "multimode" | "singlemode" | "twinax" | null {
  if (std.kind === "multimode" || std.kind === "singlemode" || std.kind === "twinax") return std.kind;
  return null;
}

/**
 * Why two ends' standards can't link, or null when they can (or when it can't be told).
 *
 * Only clear cases are called: multimode against singlemode, an optic against a copper cable, and
 * two singlemode optics of different families at the same speed (LR against ER, say), which use
 * different wavelengths or reaches and are a fault to plan around.
 */
export function standardsClash(a: string | null, b: string | null): string | null {
  const x = findStandard(a);
  const y = findStandard(b);
  if (!x || !y || x.name === y.name) return null;
  const fx = opticFamily(x);
  const fy = opticFamily(y);
  if (!fx || !fy) return null;
  if (fx !== fy) return `${x.name} is ${fx} and ${y.name} is ${fy}`;
  if (x.speed !== y.speed) return null; // a speed mismatch is reported as one
  // Different names at one speed are different optics (lanes, wavelengths), except these, which
  // are the same optic at different reaches and do link.
  if (COMPATIBLE.some((group) => group.includes(x.name) && group.includes(y.name))) return null;
  return `${x.name} and ${y.name} are different optics`;
}

const COMPATIBLE: string[][] = [
  ["1000BASE-LX", "1000BASE-LX10"],
  ["100GBASE-DR", "100GBASE-FR1", "100GBASE-LR1"],
  ["25GBASE-CR", "25GBASE-CR-S"],
];

/** "10GBASE-SR · multimode, 300–400 m" for a hint line. */
export function describeStandard(std: Standard): string {
  return `${std.name} · ${std.note}${std.ieee ? "" : " · not IEEE"}`;
}
