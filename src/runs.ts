// Physical runs: the cable of each link, port to port. A device's link to its uplink can carry a
// cable label (`cable: C-014`) and pass through a patch panel (`patch: "[[Patch A]]"`,
// `patch_port: 7`), so a run reads Laptop :1 ─ C-014 ─ Patch A :7 ─ SW1 :3. Patch panels are
// devices of the `patch-panel` type, passive, so their ports are filled by the runs through them.
// Pure, no Obsidian imports.

import { Network, resolveDevice } from "./network";
import { Device } from "./types";

export interface CableRun {
  device: Device;
  cable: string | null;
  localPort: number | null;
  /** The panel as resolved, or null with `panelName` still set when it names no panel. */
  panel: Device | null;
  panelName: string | null;
  panelPort: number | null;
  uplink: Device | null;
  uplinkName: string | null;
  uplinkPort: number | null;
}

/** Every link that says anything about its cable or patch panel, or that has an uplink. */
export function cableRuns(net: Network): CableRun[] {
  return net.devices
    .filter((d) => d.uplink || d.cable || d.patch)
    .map((d) => ({
      device: d,
      cable: d.cable,
      localPort: d.localPort,
      panel: d.patch ? resolveDevice(d.patch, net.panels) : null,
      panelName: d.patch,
      panelPort: d.patchPort,
      uplink: resolveDevice(d.uplink, net.devices),
      uplinkName: d.uplink,
      uplinkPort: d.uplinkPort,
    }))
    .sort((a, b) => (a.cable ?? "￿").localeCompare(b.cable ?? "￿", undefined, { numeric: true }) || a.device.title.localeCompare(b.device.title));
}

const end = (name: string | null, port: number | null) => (name ? `${name}${port !== null ? ` :${port}` : ""}` : "?");

/** "Laptop :1 ─ C-014 ─ Patch A :7 ─ SW1 :3" */
export function runText(run: CableRun): string {
  const parts = [end(run.device.title, run.localPort)];
  if (run.cable) parts.push(run.cable);
  if (run.panelName) parts.push(end(run.panel?.title ?? run.panelName, run.panelPort));
  parts.push(run.uplinkName ? end(run.uplink?.title ?? run.uplinkName, run.uplinkPort) : "not plugged in");
  return parts.join(" ─ ");
}

export interface PanelPort {
  port: number;
  runs: CableRun[];
}

/** A panel's ports, each with the runs through it (two on one port is a clash the health tab names). */
export function panelPorts(net: Network, panel: Device): PanelPort[] {
  const through = cableRuns(net).filter((r) => r.panel?.path === panel.path);
  const highest = Math.max(panel.ports ?? 0, ...through.map((r) => r.panelPort ?? 0));
  const out: PanelPort[] = [];
  for (let p = 1; p <= highest; p++) out.push({ port: p, runs: through.filter((r) => r.panelPort === p) });
  return out;
}

export interface RunIssue {
  severity: "error" | "warn" | "info";
  code: string;
  message: string;
  path: string;
  otherPath?: string;
}

/** What's contradictory about the runs: shared panel ports, shared cable labels, unknown panels. */
export function runIssues(net: Network): RunIssue[] {
  const out: RunIssue[] = [];
  const runs = cableRuns(net);
  const byPanelPort = new Map<string, CableRun[]>();
  for (const r of runs) {
    if (r.panelName && !r.panel) out.push({ severity: "warn", code: "patch-unknown", message: `${r.device.title} runs through "${r.panelName}", which is no patch panel note.`, path: r.device.path });
    if (r.panel && r.panelPort !== null) {
      const k = `${r.panel.path}#${r.panelPort}`;
      byPanelPort.set(k, [...(byPanelPort.get(k) ?? []), r]);
      if (r.panel.ports !== null && r.panelPort > r.panel.ports) {
        out.push({ severity: "warn", code: "patch-port-out-of-range", message: `${r.device.title} uses port ${r.panelPort} of ${r.panel.title}, which has ${r.panel.ports}.`, path: r.device.path });
      }
    }
    if (r.panel && r.panelPort === null) out.push({ severity: "info", code: "patch-port-missing", message: `${r.device.title} runs through ${r.panel.title} but no port on it is recorded.`, path: r.device.path });
  }
  for (const [, list] of byPanelPort) {
    if (list.length < 2) continue;
    const [a, b] = list;
    out.push({ severity: "error", code: "patch-port-clash", message: `Port ${a.panelPort} of ${a.panel?.title} is claimed by ${list.map((r) => r.device.title).join(" and ")}.`, path: a.device.path, otherPath: b.device.path });
  }
  const byLabel = new Map<string, CableRun[]>();
  for (const r of runs) if (r.cable) byLabel.set(r.cable.toLowerCase(), [...(byLabel.get(r.cable.toLowerCase()) ?? []), r]);
  for (const [, list] of byLabel) {
    if (list.length < 2) continue;
    out.push({ severity: "warn", code: "cable-label-twice", message: `Cable ${list[0].cable} is on ${list.length} links: ${list.map((r) => r.device.title).join(", ")}.`, path: list[0].device.path, otherPath: list[1].device.path });
  }
  return out;
}

/** The cable schedule as a markdown table, one row per run, by cable label. */
export function cableSchedule(net: Network): string {
  const cell = (s: string | number | null) => (s === null || s === "" ? "—" : String(s).replace(/\|/g, "\\|"));
  const rows = cableRuns(net).map((r) =>
    `| ${cell(r.cable)} | ${cell(r.device.title)} | ${cell(r.localPort)} | ${cell(r.panel?.title ?? r.panelName)} | ${cell(r.panelPort)} | ${cell(r.uplink?.title ?? r.uplinkName)} | ${cell(r.uplinkPort)} |`
  );
  return ["| Cable | From | Port | Patch panel | Panel port | To | Port |", "|---|---|--:|---|--:|---|--:|", ...rows].join("\n");
}
