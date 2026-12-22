// Settings data and migration. Kept apart from the settings *tab* because that has to import
// Obsidian, which cannot be loaded in a unit test — and the migration is the one piece here with
// a history of going wrong.

import { DEFAULT_DEVICE_TYPES, DeviceType } from "./deviceTypes";
import { LayoutMode } from "./topology";
import { ExportFormat } from "./exports";
import type { ReportSections } from "./report";
import { DEFAULT_SECTIONS } from "./report";

export interface BrewinLanSettings {
  /** Tag that marks a note as a device. A nested tag counts too. */
  deviceTag: string;
  /** Tag that marks a note as a VLAN or subnet. */
  segmentTag: string;
  /** Where "new device" writes. Notes here also count as devices if they carry an address field. */
  devicesFolder: string;
  segmentsFolder: string;
  /** The note new devices and segments point `up:` at. */
  hubNote: string;
  /** Local domain names are qualified with in the exports. */
  lanDomain: string;

  layoutMode: LayoutMode;
  nodeSpacing: number;
  levelSpacing: number;
  showInternet: boolean;
  /** Retired kit: out of the diagram and the clash checks unless this is on. */
  includeRetired: boolean;
  /** Above this many addresses the address map lists instead of drawing a grid. */
  maxGridCells: number;
  /** Remembered between openings, since it is nearly always the same one wanted. */
  lastExport: ExportFormat;

  /** Electricity unit rate in pence per kWh, for the running-cost figures. */
  pencePerKwh: number;
  currencySymbol: string;

  deviceTypes: DeviceType[];

  /** What a customer report says about you, and which sections it has by default. */
  businessName: string;
  /** Vault path of a logo image for the report's cover, or "". */
  businessLogo: string;
  preparedBy: string;
  reportFooter: string;
  reportSections: ReportSections;

  /** Feature switches: off hides the feature's tab, buttons, commands and checks; notes keep what it wrote. */
  powerOn: boolean;
  exportsOn: boolean;
  healthOn: boolean;
  rulesOn: boolean;
  importOn: boolean;
  changeLogOn: boolean;
  calculatorOn: boolean;
  reportsOn: boolean;

  settingsVersion: number;
}

export type FeatureSwitch = "powerOn" | "exportsOn" | "healthOn" | "rulesOn" | "importOn" | "changeLogOn" | "calculatorOn" | "reportsOn";
export const FEATURE_SWITCHES: FeatureSwitch[] = ["powerOn", "exportsOn", "healthOn", "rulesOn", "importOn", "changeLogOn", "calculatorOn", "reportsOn"];

export const SETTINGS_VERSION = 1;

export const DEFAULT_SETTINGS: BrewinLanSettings = {
  deviceTag: "Network/Device",
  segmentTag: "Network/VLAN",
  devicesFolder: "Network/Devices",
  segmentsFolder: "Network/Segments",
  hubNote: "Network",
  lanDomain: "home.arpa",
  layoutMode: "tree",
  nodeSpacing: 150,
  levelSpacing: 120,
  showInternet: true,
  includeRetired: false,
  maxGridCells: 1024,
  lastExport: "dnsmasq-dhcp",
  // Roughly the GB price cap for electricity. Set it to your actual tariff — the yearly figures
  // are only as good as this number, and it is the one input nothing can derive.
  pencePerKwh: 27,
  currencySymbol: "£",
  deviceTypes: DEFAULT_DEVICE_TYPES,
  businessName: "",
  businessLogo: "",
  preparedBy: "",
  reportFooter: "",
  reportSections: { ...DEFAULT_SECTIONS },
  powerOn: true,
  exportsOn: true,
  healthOn: true,
  rulesOn: true,
  importOn: true,
  changeLogOn: true,
  calculatorOn: true,
  reportsOn: true,
  settingsVersion: SETTINGS_VERSION,
};

/**
 * Merges saved settings over the defaults.
 *
 * Device types are merged **by id**, with any default the saved list is missing appended. That
 * matters because the plugin rewrites `data.json` as it runs: a saved copy of the type list would
 * otherwise shadow the code's, and a type added in a later version would never appear — exactly
 * the bug that left two Atlas categories rendering grey for weeks. Edits the user has made to a
 * type are kept, since their copy wins for ids that exist in both.
 */
export function migrateSettings(raw: unknown): BrewinLanSettings {
  const saved = (raw ?? {}) as Partial<BrewinLanSettings>;
  const settings: BrewinLanSettings = { ...DEFAULT_SETTINGS, ...saved };

  const savedTypes = Array.isArray(saved.deviceTypes) ? saved.deviceTypes.filter((t) => t && typeof t.id === "string") : [];
  const byId = new Map<string, DeviceType>();
  for (const type of savedTypes) {
    byId.set(type.id, {
      id: type.id,
      label: typeof type.label === "string" && type.label ? type.label : type.id,
      icon: typeof type.icon === "string" && type.icon ? type.icon : "circle-dot",
      hosts: Boolean(type.hosts),
      defaultPorts: typeof type.defaultPorts === "number" ? type.defaultPorts : undefined,
    });
  }
  // `switch` became `l2-switch` and `l3-switch` in 1.1.0. A saved copy of the old type would
  // otherwise sit in the list forever and keep claiming every `device: switch` note, so it is
  // dropped once the replacements exist — the alias on `l2-switch` then resolves those notes.
  if (byId.has("switch") && DEFAULT_DEVICE_TYPES.some((t) => t.id === "l2-switch")) byId.delete("switch");

  const merged = [...byId.values()];
  for (const fallback of DEFAULT_DEVICE_TYPES) {
    if (!byId.has(fallback.id)) merged.push({ ...fallback });
  }
  settings.deviceTypes = merged.length ? merged : DEFAULT_DEVICE_TYPES.map((t) => ({ ...t }));

  // Numbers that came back as strings from a hand-edited data.json, and nonsense clamped.
  settings.nodeSpacing = clamp(Number(settings.nodeSpacing), 60, 400, DEFAULT_SETTINGS.nodeSpacing);
  settings.levelSpacing = clamp(Number(settings.levelSpacing), 60, 400, DEFAULT_SETTINGS.levelSpacing);
  settings.maxGridCells = clamp(Number(settings.maxGridCells), 64, 8192, DEFAULT_SETTINGS.maxGridCells);
  if (settings.layoutMode !== "tree" && settings.layoutMode !== "vlan") settings.layoutMode = "tree";
  settings.deviceTag = String(settings.deviceTag || DEFAULT_SETTINGS.deviceTag).replace(/^#/, "");
  settings.segmentTag = String(settings.segmentTag || DEFAULT_SETTINGS.segmentTag).replace(/^#/, "");
  settings.lanDomain = String(settings.lanDomain || DEFAULT_SETTINGS.lanDomain).replace(/^\.+|\.+$/g, "");
  for (const k of ["businessName", "businessLogo", "preparedBy", "reportFooter"] as const) settings[k] = typeof saved[k] === "string" ? saved[k].trim() : "";
  // Only known sections, only true/false: a hand-edited or older data.json can't break the report.
  const savedSections = (saved.reportSections ?? {}) as Record<string, unknown>;
  settings.reportSections = { ...DEFAULT_SECTIONS };
  for (const k of Object.keys(DEFAULT_SECTIONS) as (keyof ReportSections)[]) if (typeof savedSections[k] === "boolean") settings.reportSections[k] = savedSections[k];
  for (const k of FEATURE_SWITCHES) settings[k] = typeof saved[k] === "boolean" ? saved[k] : true;
  settings.settingsVersion = SETTINGS_VERSION;
  return settings;
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

