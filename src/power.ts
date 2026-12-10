// What the network draws, and whether a PoE switch can actually supply it.
//
// Two separate questions share one set of numbers:
//
//   projection — given what each device is rated at, does the switch's PoE budget cover it, and
//                what does the whole lot cost to leave running?
//   logging    — what did a meter actually say, and when?
//
// The distinction that matters most here is **PSE watts versus PD watts**. A PoE budget is metered
// at the switch, not at the device: an 802.3bt class 6 camera receives 51 W but reserves 60 W of
// budget, because the difference is lost in the cable. Modelling only the device-side figure makes
// a switch look like it has headroom it does not have, so the budget maths always uses the PSE
// side and the device side is shown alongside for sanity.
//
// Pure — no Obsidian imports.

import { externalPaths, parentLinks, Network } from "./network";
import { resolvePort } from "./ports";
import { Device } from "./types";

/** 802.3 power classes. `pse` is what the budget is charged; `pd` is what reaches the device. */
export interface PoeClassDef {
  cls: number;
  standard: "802.3af" | "802.3at" | "802.3bt Type 3" | "802.3bt Type 4";
  shorthand: "PoE" | "PoE+" | "PoE++";
  pse: number;
  pd: number;
}

export const POE_CLASSES: PoeClassDef[] = [
  { cls: 0, standard: "802.3af", shorthand: "PoE", pse: 15.4, pd: 12.95 },
  { cls: 1, standard: "802.3af", shorthand: "PoE", pse: 4.0, pd: 3.84 },
  { cls: 2, standard: "802.3af", shorthand: "PoE", pse: 7.0, pd: 6.49 },
  { cls: 3, standard: "802.3af", shorthand: "PoE", pse: 15.4, pd: 12.95 },
  { cls: 4, standard: "802.3at", shorthand: "PoE+", pse: 30.0, pd: 25.5 },
  { cls: 5, standard: "802.3bt Type 3", shorthand: "PoE++", pse: 45.0, pd: 40.0 },
  { cls: 6, standard: "802.3bt Type 3", shorthand: "PoE++", pse: 60.0, pd: 51.0 },
  { cls: 7, standard: "802.3bt Type 4", shorthand: "PoE++", pse: 75.0, pd: 62.0 },
  { cls: 8, standard: "802.3bt Type 4", shorthand: "PoE++", pse: 90.0, pd: 71.3 },
];

export const POE_CLASS_BY_ID = new Map<number, PoeClassDef>(POE_CLASSES.map((c) => [c.cls, c]));

/**
 * Where a figure came from. Carried everywhere a watt figure is, because "measured last Tuesday"
 * and "the class maximum, which it will never actually reach" deserve to look different on screen.
 */
export type PowerSource = "measured" | "declared" | "estimated" | "class" | "unknown";

export const SOURCE_LABEL: Record<PowerSource, string> = {
  measured: "measured",
  declared: "from the datasheet",
  estimated: "an estimate",
  class: "PoE class maximum",
  unknown: "not recorded",
};

export interface Draw {
  watts: number | null;
  source: PowerSource;
}

/**
 * What this device draws from the mains, ignoring any PoE it supplies.
 *
 * A measured figure wins over a declared one, because a plug meter beats a datasheet. Nothing is
 * ever invented from the device type: a guess here would propagate into the yearly cost and read
 * as fact.
 */
export function mainsDraw(device: Device): Draw {
  if (device.power.measuredWatts !== null) return { watts: device.power.measuredWatts, source: "measured" };
  if (device.power.watts !== null) return { watts: device.power.watts, source: "declared" };
  // An estimate is last, and says so. Projection needs rough figures to work at all; what it must
  // never do is let one pass as a measurement once it is sitting in a yearly cost.
  if (device.power.wattsEstimated !== null) return { watts: device.power.wattsEstimated, source: "estimated" };
  return { watts: null, source: "unknown" };
}

/** What this device costs its switch's PoE budget — the PSE-side figure. */
export function poeDraw(device: Device): Draw {
  if (!isPd(device)) return { watts: null, source: "unknown" };
  if (device.power.poeWatts !== null) return { watts: device.power.poeWatts, source: "measured" };
  const def = device.power.poeClass === null ? undefined : POE_CLASS_BY_ID.get(device.power.poeClass);
  if (def) return { watts: def.pse, source: "class" };
  return { watts: null, source: "unknown" };
}

/** Is this device powered over Ethernet? Declaring a class or a draw says so without a flag. */
export function isPd(device: Device): boolean {
  return device.power.poePowered || device.power.poeClass !== null || device.power.poeWatts !== null;
}

/** Can this device supply PoE? A budget is the thing that makes it a PSE worth modelling. */
export function isPse(device: Device): boolean {
  return device.power.poeBudget !== null && device.power.poeBudget > 0;
}

export interface PoeSupply {
  pse: Device;
  budget: number;
  /** PSE-side watts reserved by everything plugged into it. */
  allocated: number;
  headroom: number;
  /** 0–1 against the budget. */
  fraction: number;
  overBudget: boolean;
  loads: PoeLoad[];
  /** PDs whose draw is unknown, so the figure above is an understatement. */
  unknownCount: number;
}

export interface PoeLoad {
  device: Device;
  draw: Draw;
  /** Device-side watts, for display — what actually arrives. */
  delivered: number | null;
  /** The PSE port it lands on, when recorded. */
  port: number | null;
  /** Set when that port cannot supply PoE at all. */
  onNonPoePort: boolean;
  /** Set when this one device wants more than the PSE allows per port. */
  overPortLimit: boolean;
}

/**
 * Works out the PoE load on every switch that declares a budget.
 *
 * A PD is attached to a PSE by its own `uplink:` — the same link the topology already draws — so
 * there is no second place to record what is plugged into what.
 */
export function poeSupplies(net: Network, includeRetired = false): PoeSupply[] {
  const links = parentLinks(net.devices, externalPaths(net));
  const parentOf = new Map(links.map((l) => [l.device.path, l]));

  const supplies: PoeSupply[] = [];
  for (const pse of net.devices) {
    if (!isPse(pse)) continue;
    if (!includeRetired && pse.status === "retired") continue;

    const loads: PoeLoad[] = [];
    for (const device of net.devices) {
      if (!isPd(device)) continue;
      if (!includeRetired && device.status === "retired") continue;
      const link = parentOf.get(device.path);
      if (!link || link.parent?.path !== pse.path) continue;

      const draw = poeDraw(device);
      const port = link.port;
      const resolved = port === null ? null : resolvePort(pse, port);
      const def = device.power.poeClass === null ? undefined : POE_CLASS_BY_ID.get(device.power.poeClass);
      const limit = pse.power.poeMaxPerPort;

      loads.push({
        device,
        draw,
        delivered: device.power.poeWatts !== null ? null : def?.pd ?? null,
        port,
        // Only a positive statement counts: an unrecorded port is a gap, not a fault.
        onNonPoePort: resolved !== null && resolved.poe === false,
        overPortLimit: limit !== null && draw.watts !== null && draw.watts > limit,
      });
    }

    const allocated = loads.reduce((sum, l) => sum + (l.draw.watts ?? 0), 0);
    const budget = pse.power.poeBudget as number;
    supplies.push({
      pse,
      budget,
      allocated,
      headroom: budget - allocated,
      fraction: budget > 0 ? allocated / budget : 0,
      overBudget: allocated > budget,
      loads: loads.sort((a, b) => (b.draw.watts ?? 0) - (a.draw.watts ?? 0)),
      unknownCount: loads.filter((l) => l.draw.watts === null).length,
    });
  }
  return supplies.sort((a, b) => b.fraction - a.fraction);
}

export interface SiteTotal {
  /** Mains draw of everything that has a figure. */
  mainsWatts: number;
  /** PSE-side watts delivered over Ethernet — carried separately so it is never double-counted. */
  poeWatts: number;
  totalWatts: number;
  kwhPerDay: number;
  kwhPerYear: number;
  /** In whatever currency the unit rate is in. */
  costPerYear: number;
  /** Devices with no mains figure, which is what makes the total a floor rather than an answer. */
  unknownDevices: Device[];
  countedDevices: number;
  /** How much of `mainsWatts` rests on estimates rather than measurement or a datasheet. */
  estimatedWatts: number;
  estimatedDevices: number;
}

/**
 * Site-wide continuous draw.
 *
 * `watts:` on a PSE is its own consumption *excluding* the PoE it hands out — otherwise the PoE
 * load would be counted twice, once in the switch's own figure and once in each powered device.
 * A meter at the wall reads the sum of both, so the UI shows them apart and added.
 */
export function siteTotal(net: Network, pencePerKwh: number, includeRetired = false): SiteTotal {
  const devices = net.devices.filter((d) => includeRetired || d.status !== "retired");
  // PoE comes from the supply model so an unbudgeted PSE's loads still count.
  const poeWatts = poeSupplies(net, includeRetired).reduce((sum, s) => sum + s.allocated, 0);

  let mainsWatts = 0;
  let estimatedWatts = 0;
  let estimatedDevices = 0;
  const unknownDevices: Device[] = [];
  let countedDevices = 0;
  for (const device of devices) {
    // A PD is fed by its switch, so its draw is already inside that switch's PoE figure.
    if (isPd(device)) continue;
    const draw = mainsDraw(device);
    if (draw.watts === null) {
      unknownDevices.push(device);
      continue;
    }
    mainsWatts += draw.watts;
    countedDevices += 1;
    if (draw.source === "estimated") {
      estimatedWatts += draw.watts;
      estimatedDevices += 1;
    }
  }

  const totalWatts = mainsWatts + poeWatts;
  const kwhPerDay = (totalWatts * 24) / 1000;
  const kwhPerYear = kwhPerDay * 365;
  return {
    mainsWatts,
    poeWatts,
    totalWatts,
    kwhPerDay,
    kwhPerYear,
    costPerYear: (kwhPerYear * pencePerKwh) / 100,
    unknownDevices,
    countedDevices,
    estimatedWatts,
    estimatedDevices,
  };
}

export function formatWatts(watts: number | null): string {
  if (watts === null) return "—";
  return watts >= 100 ? `${Math.round(watts)} W` : `${Math.round(watts * 10) / 10} W`;
}

export function formatKwh(kwh: number): string {
  return kwh >= 100 ? `${Math.round(kwh)} kWh` : `${Math.round(kwh * 10) / 10} kWh`;
}

export function formatMoney(amount: number, symbol = "£"): string {
  return `${symbol}${amount.toFixed(2)}`;
}

/** The class a given PSE-side wattage needs — what to fit when shopping for a switch. */
export function classForWatts(watts: number): PoeClassDef | null {
  return POE_CLASSES.filter((c) => c.cls >= 1).sort((a, b) => a.pse - b.pse).find((c) => c.pse >= watts) ?? null;
}
