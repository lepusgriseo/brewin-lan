// The customer report: one Markdown document from one network. Pure string building: the caller
// hands over the network, the health findings and power figures it already computed, and what comes
// back is exactly what is written to the note, so the tests can read the whole document.
//
// Only modelled fields are printed (never a raw copy of a note), so a password typed into a device
// note cannot reach the report. Sections with nothing in them are left out rather than printed as
// empty tables: a customer should not read "none".

import { Customer, ReportRecord } from "./customer";
import { DeviceType } from "./deviceTypes";
import { compareIps, formatRange, usableHosts } from "./ip";
import { linkPorts, Network, resolveUplink, segmentKey, segmentLabel } from "./network";
import { formatWatts, PoeSupply } from "./power";
import { formatSpeeds, portNumbers, resolvePort } from "./ports";
import { cableRuns, cableSchedule } from "./runs";
import { hasRouting } from "./routing";
import { Device, Issue } from "./types";

export interface ReportSections {
  summary: boolean;
  diagram: boolean;
  vlanDiagram: boolean;
  addressPlan: boolean;
  inventory: boolean;
  portMaps: boolean;
  cables: boolean;
  routing: boolean;
  dhcp: boolean;
  power: boolean;
  findings: boolean;
  changes: boolean;
}

export const DEFAULT_SECTIONS: ReportSections = {
  summary: true, diagram: true, vlanDiagram: false, addressPlan: true, inventory: true, portMaps: true,
  cables: true, routing: true, dhcp: true, power: true, findings: false, changes: true,
};

export const SECTION_LABELS: Record<keyof ReportSections, string> = {
  summary: "Summary",
  diagram: "Network diagram",
  vlanDiagram: "Diagram by VLAN",
  addressPlan: "Address plan",
  inventory: "Devices and addresses",
  portMaps: "Switch port maps",
  cables: "Cable schedule",
  routing: "Routing and redundancy",
  dhcp: "DHCP reservations and DNS",
  power: "Power and PoE",
  findings: "Findings and recommendations",
  changes: "Change history",
};

export interface Business {
  name: string;
  /** Vault path of a logo image, or "". */
  logo: string;
  preparedBy: string;
  footer: string;
}

export interface ReportInput {
  net: Network;
  types: DeviceType[];
  customer: Customer;
  business: Business;
  sections: ReportSections;
  /** Health findings for this network, already filtered to the features that are switched on. */
  issues: Issue[];
  supplies: PoeSupply[];
  domain: string;
  /** YYYY-MM-DD. */
  today: string;
  revision: number;
  /** The date of the previous report: change history lists what happened after it. */
  since: string | null;
  history: ReportRecord[];
  /** What this revision changed, for the document-control table. */
  note: string;
  /** Vault file names of the saved diagrams, or null when none was made. */
  diagram: string | null;
  vlanDiagram: string | null;
}

/** A page break the PDF export honours, written inline so it works without the plugin's CSS. */
export const PAGE_BREAK = '<div class="lan-pagebreak" style="break-after: page; page-break-after: always;"></div>';

const cell = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined || v === "") return "—";
  return String(v).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
};

function table(head: string[], rows: (string | number | null | undefined)[][], align: ("l" | "r")[] = []): string[] {
  if (rows.length === 0) return [];
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map((_, i) => (align[i] === "r" ? "--:" : "---")).join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
    "",
  ];
}

const label = (types: DeviceType[], id: string): string => types.find((t) => t.id === id)?.label ?? id;
const live = (d: Device): boolean => d.status !== "retired";

function cover(i: ReportInput): string[] {
  const c = i.customer;
  const out: string[] = [];
  if (i.business.logo) out.push(`![[${i.business.logo}|200]]`, "");
  out.push(`# Network documentation`, "", `## ${c.name || i.net.site.name}`, "");
  const rows: [string, string][] = [
    ["Site", c.siteAddress],
    ["Contact", [c.contact, c.contactPhone].filter(Boolean).join(" · ")],
    ["Internet", [c.isp, c.circuitId].filter(Boolean).join(" · ")],
    ["Support hours", c.supportHours],
    ["Prepared by", [i.business.preparedBy, i.business.name].filter(Boolean).join(", ")],
    ["Date", i.today],
    ["Revision", `r${i.revision}`],
  ];
  out.push(...rows.filter(([, v]) => v).map(([k, v]) => `**${k}:** ${v}  `), "");
  return out;
}

function summary(i: ReportInput): string[] {
  const devs = i.net.devices.filter(live);
  const switches = devs.filter((d) => /switch/.test(d.type) && portNumbers(d).length > 0);
  const vlans = new Set(i.net.segments.map((s) => s.vlanId).filter((v): v is number => v !== null));
  const open = i.issues.filter((x) => x.severity !== "info").length;
  const rows: [string, string | number][] = [
    ["Devices", devs.length],
    ["Networks (subnets)", i.net.segments.length],
    ["VLANs", vlans.size],
    ["Switches", switches.length],
  ];
  if (i.sections.findings) rows.push(["Open findings", open]);
  return ["## Summary", "", ...rows.map(([k, v]) => `- ${k}: **${v}**`), ""];
}

function addressPlan(i: ReportInput): string[] {
  const rows = i.net.segments.map((s) => {
    const key = segmentKey(s);
    const used = i.net.placements.filter((p) => p.segment && segmentKey(p.segment) === key && p.ipInt !== null && live(p.device)).length;
    const size = s.cidr ? usableHosts(s.cidr.prefix) : null;
    return [
      segmentLabel(s), s.cidrText, s.gateway, s.poolText || (s.pool ? formatRange(s.pool) : null),
      s.reserved.map(formatRange).join(", ") || null, s.purpose, size === null ? `${used}` : `${used} of ${size}`,
    ];
  });
  if (!rows.length) return [];
  return ["## Address plan", "", ...table(["Network", "Range", "Gateway", "DHCP pool", "Reserved", "Purpose", "In use"], rows)];
}

function inventory(i: ReportInput): string[] {
  const devs = i.net.devices.filter(live);
  if (!devs.length) return [];
  const sorted = [...devs].sort((a, b) => label(i.types, a.type).localeCompare(label(i.types, b.type)) || a.title.localeCompare(b.title));
  const out = [
    "## Devices", "",
    ...table(
      ["Device", "Type", "Location", "Make and model", "Serial", "Firmware", "Warranty", "Status"],
      sorted.map((d) => [d.title, label(i.types, d.type), d.location, [d.make, d.model].filter(Boolean).join(" "), d.serial, d.firmware, d.warranty, d.status])
    ),
  ];
  const addr = i.net.placements
    .filter((p) => p.iface.ip !== null && live(p.device))
    .sort((a, b) => compareIps(a.iface.ip as string, b.iface.ip as string))
    .map((p) => [
      p.device.title, p.iface.name === "primary" ? "" : p.iface.name,
      `${p.iface.ip}${p.iface.prefix !== null ? "/" + p.iface.prefix : ""}`, p.iface.mac,
      p.segment ? segmentLabel(p.segment) : null, p.iface.assign === "unknown" ? null : p.iface.assign,
      p.iface === p.device.ifaces[0] && p.device.uplink ? p.device.uplink + linkPorts(p.device) : null,
    ]);
  if (addr.length) out.push("## Addresses and connections", "", ...table(["Device", "Interface", "Address", "MAC", "Network", "Assigned", "Connected to"], addr));
  return out;
}

/** What is on the far side of a switch's port: a device that plugs into it, or the link it uplinks over. */
function portPeer(net: Network, device: Device, port: number): string | null {
  const down = net.devices.filter((c) => c.uplinkPort === port && resolveUplink(c, net.devices)?.path === device.path && live(c));
  const peers = down.map((c) => c.title);
  if (device.localPort === port && device.uplink) {
    const up = resolveUplink(device, net.devices);
    peers.push(`${up?.title ?? device.uplink}${device.uplinkPort !== null ? ` (port ${device.uplinkPort})` : ""} ↑`);
  }
  return peers.length ? peers.join(", ") : null;
}

function portMaps(i: ReportInput): string[] {
  const out: string[] = [];
  const hosts = i.net.devices.filter((d) => live(d) && portNumbers(d).length > 0 && (/switch/.test(d.type) || d.portGroups.length > 0 || d.portConfig.length > 0));
  for (const d of hosts.sort((a, b) => a.title.localeCompare(b.title))) {
    const rows = portNumbers(d).map((n) => {
      const p = resolvePort(d, n);
      const vlan = p.shutdown ? "shut down" : p.mode === "trunk" ? `trunk${p.vlan !== null ? ` (native ${p.vlan})` : ""}${p.allowed.length ? `, ${p.allowed.join(", ")}` : ""}` : p.vlan !== null ? `access ${p.vlan}` : null;
      const speed = formatSpeeds(p.speeds);
      return [n, portPeer(i.net, d, n), p.label, [p.connector ?? p.medium, speed].filter(Boolean).join(" "), p.poe ? "PoE" : null, vlan];
    });
    out.push(`### ${d.title}`, "", ...table(["Port", "Connected to", "Label", "Type", "PoE", "VLAN"], rows, ["r"]));
  }
  return out.length ? ["## Switch port maps", "", ...out] : [];
}

function cables(i: ReportInput): string[] {
  return cableRuns(i.net).length ? ["## Cable schedule", "", cableSchedule(i.net), ""] : [];
}

function routing(i: ReportInput): string[] {
  const out: string[] = [];
  const routers = i.net.devices.filter((d) => live(d) && hasRouting(d.routing));
  const routes = routers.flatMap((d) => d.routing.routes.map((r) => [d.title, r.to, r.via, r.distance, r.label]));
  if (routes.length) out.push("### Static routes", "", ...table(["On", "To", "Via", "Distance", "Note"], routes));
  const proto = routers.flatMap((d) => [
    d.routing.ospf ? [d.title, "OSPF", d.routing.ospf.process, d.routing.ospf.routerId] : null,
    d.routing.eigrp ? [d.title, "EIGRP", d.routing.eigrp.as, d.routing.eigrp.routerId] : null,
    d.routing.bgp ? [d.title, "BGP", d.routing.bgp.as, d.routing.bgp.routerId] : null,
  ]).filter((r): r is (string | number | null)[] => r !== null);
  if (proto.length) out.push("### Routing protocols", "", ...table(["On", "Protocol", "Process or AS", "Router ID"], proto));
  const fhrp = i.net.devices.filter(live).flatMap((d) => d.fhrp.map((e) => [d.title, e.protocol?.toUpperCase() ?? null, e.group, e.vip, e.priority, e.label]));
  if (fhrp.length) out.push("### Gateway redundancy", "", ...table(["Device", "Protocol", "Group", "Virtual address", "Priority", "Note"], fhrp));
  const stp = i.net.devices.filter((d) => live(d) && (d.stp.mode || d.stp.priority !== null)).map((d) => [d.title, d.stp.mode, d.stp.priority]);
  if (stp.length) out.push("### Spanning tree", "", ...table(["Switch", "Mode", "Priority"], stp));
  return out.length ? ["## Routing and redundancy", "", ...out] : [];
}

function dhcp(i: ReportInput): string[] {
  const rows = i.net.placements
    .filter((p) => p.iface.ip !== null && live(p.device) && (p.iface.assign === "static" || p.iface.assign === "reserved"))
    .sort((a, b) => compareIps(a.iface.ip as string, b.iface.ip as string))
    .map((p) => [p.device.title, `${p.device.hostname}.${i.domain}`, p.iface.ip, p.iface.mac, p.iface.assign === "reserved" ? "DHCP reservation" : "static"]);
  return rows.length ? ["## DHCP reservations and DNS", "", ...table(["Device", "Name", "Address", "MAC", "How"], rows)] : [];
}

function power(i: ReportInput): string[] {
  const rows = i.supplies.map((s) => [s.pse.title, formatWatts(s.budget), formatWatts(s.allocated), formatWatts(s.headroom), s.overBudget ? "over budget" : null]);
  return rows.length ? ["## Power and PoE", "", ...table(["Switch", "PoE budget", "Reserved", "Spare", ""], rows)] : [];
}

const SEVERITY: Record<string, string> = { error: "Fix", warn: "Check", info: "Note" };

function findings(i: ReportInput): string[] {
  const rows = i.issues.filter((x) => x.code !== "secret-in-note").map((x) => [SEVERITY[x.severity] ?? x.severity, x.message, x.fix?.label ?? null]);
  return rows.length ? ["## Findings and recommendations", "", ...table(["", "Finding", "Suggested change"], rows)] : [];
}

function changes(i: ReportInput): string[] {
  const rows = i.net.devices
    .flatMap((d) => d.changes.filter((c) => c.date !== null && (i.since === null || c.date > i.since)).map((c) => [c.date as string, d.title, c.text]))
    .sort((a, b) => a[0].localeCompare(b[0]));
  return rows.length ? ["## Changes since " + (i.since ?? "the start"), "", ...table(["Date", "Device", "Change"], rows)] : [];
}

function control(i: ReportInput): string[] {
  const now: ReportRecord = { date: i.today, revision: i.revision, note: i.note };
  const all = [...i.history.filter((h) => h.revision !== i.revision), now].sort((a, b) => a.revision - b.revision);
  return ["## Document control", "", ...table(["Revision", "Date", "Notes"], all.map((r) => [`r${r.revision}`, r.date, r.note || (r.revision === 1 ? "First issue" : null)]))];
}

/** Sections that start a new page; the rest follow on, so a short section isn't left alone on a sheet. */
const NEW_PAGE: ReadonlySet<string> = new Set(["diagram", "vlanDiagram", "addressPlan", "portMaps", "findings"]);

/** Each section's pieces in order; empty ones drop out. Big sections start a new page. */
export function buildReport(i: ReportInput): string {
  const s = i.sections;
  const diagram = (file: string | null, title: string): string[] => (file ? [`## ${title}`, "", `![[${file}]]`, ""] : []);
  const named: [string, string[]][] = [
    ["cover", cover(i)],
    ["summary", s.summary ? summary(i) : []],
    ["diagram", s.diagram ? diagram(i.diagram, "Network diagram") : []],
    ["vlanDiagram", s.vlanDiagram ? diagram(i.vlanDiagram, "Network diagram by VLAN") : []],
    ["addressPlan", s.addressPlan ? addressPlan(i) : []],
    ["inventory", s.inventory ? inventory(i) : []],
    ["portMaps", s.portMaps ? portMaps(i) : []],
    ["cables", s.cables ? cables(i) : []],
    ["routing", s.routing ? routing(i) : []],
    ["dhcp", s.dhcp ? dhcp(i) : []],
    ["power", s.power ? power(i) : []],
    ["findings", s.findings ? findings(i) : []],
    ["changes", s.changes ? changes(i) : []],
    ["control", control(i)],
  ];
  const blocks = named.filter(([, b]) => b.length > 0);
  const frontmatter = ["---", "cssclasses:", "  - brewin-lan-report", `customer: ${JSON.stringify(i.customer.name || i.net.site.name)}`, `revision: ${i.revision}`, `date: ${i.today}`, "---", ""];
  const footer = i.business.footer ? [PAGE_FOOTER_RULE, `<p class="lan-footer">${i.business.footer.replace(/</g, "&lt;")}</p>`, ""] : [];
  const body = blocks.map(([name, b], n) => (n > 0 && NEW_PAGE.has(name) ? `${PAGE_BREAK}\n\n` : "") + b.join("\n")).join("\n\n");
  return [...frontmatter, body, ...footer].join("\n").replace(/\n{3,}/g, "\n\n");
}

const PAGE_FOOTER_RULE = "---";
