// A device's change log: one line per change made from the plugin, kept in the note's `changes:`
// list, oldest first, so it reads like a logbook in the properties panel and survives anything
// that edits the note by hand. "2026-12-06 address: 192.168.0.70/24 → 192.168.0.72/24".
// Pure, no Obsidian imports.

import { Device } from "./types";

export interface ChangeEntry {
  /** YYYY-MM-DD, or null for a line written without one. */
  date: string | null;
  text: string;
}

const DATED = /^(\d{4}-\d{2}-\d{2})\s*[·:-]?\s*(.*)$/;

/** The `changes:` list as written: plain lines, or `{date, change}` mappings. */
export function parseChanges(value: unknown): ChangeEntry[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
  const out: ChangeEntry[] = [];
  for (const v of list) {
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const text = String(o.change ?? o.text ?? "").trim();
      if (text) out.push({ date: o.date ? String(o.date).slice(0, 10) : null, text });
      continue;
    }
    const s = String(v ?? "").trim();
    if (!s) continue;
    const m = DATED.exec(s);
    out.push(m ? { date: m[1], text: m[2] } : { date: null, text: s });
  }
  return out;
}

const shown = (v: string | null | undefined) => (v === null || v === undefined || v === "" ? "none" : v);

/** "address: A → B", or null when nothing changed (so a Save that changes nothing logs nothing). */
export function changeText(what: string, from: string | null | undefined, to: string | null | undefined): string | null {
  if (shown(from).toLowerCase() === shown(to).toLowerCase()) return null;
  return `${what}: ${shown(from)} → ${shown(to)}`;
}

export const changeLine = (date: string, text: string) => `${date} ${text}`;

/** How a link reads in the log: "SW1 port 3, our port 1". */
export function uplinkText(title: string | null, port: number | null, localPort: number | null): string | null {
  if (!title) return null;
  return [title, port !== null ? `port ${port}` : null, localPort !== null ? `our port ${localPort}` : null].filter(Boolean).join(", ");
}

export const uplinkOf = (d: Device) => uplinkText(d.uplink, d.uplinkPort, d.localPort);

export function addressOf(d: Device): string | null {
  const i = d.ifaces[0];
  if (!i || i.ip === null) return null;
  return i.prefix === null ? i.ip : `${i.ip}/${i.prefix}`;
}

export function runOf(d: Device): string | null {
  if (!d.cable && !d.patch) return null;
  return [d.cable, d.patch ? `via ${d.patch}${d.patchPort !== null ? ` port ${d.patchPort}` : ""}` : null].filter(Boolean).join(" ");
}

/** Newest first, for showing. */
export function recentChanges(entries: readonly ChangeEntry[], n: number): ChangeEntry[] {
  return [...entries].reverse().slice(0, n);
}
