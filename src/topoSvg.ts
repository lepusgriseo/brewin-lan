// The diagram as a standalone SVG, for documentation: what the Topology tab shows (links coloured
// by segment, port labels, VLAN bands, a badge and a label per device), with every colour resolved,
// so the file looks the same opened anywhere. Pure, no Obsidian imports; the view resolves the
// theme's colours and icons and passes them in.

import { Segment } from "./types";
import { Topology } from "./topology";

export interface SvgPalette {
  background: string;
  text: string;
  muted: string;
  card: string;
  border: string;
  font: string;
}

export interface SvgOptions {
  palette: SvgPalette;
  /** A segment's colour as a concrete CSS colour (not a var()). */
  colour: (segment: Segment | null) => string;
  /** The inner markup of a 24×24 stroke icon for a node, or null for a plain dot. */
  icon: (type: string, id: string) => string | null;
  title: string;
  /** Spacing between devices, for the band labels' margin. */
  nodeSpacing: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r1 = (n: number) => Math.round(n * 10) / 10;

const R = 22;
const PAD = 60;

export function topologySvg(topo: Topology, o: SvgOptions): string {
  const p = o.palette;
  const bandMargin = topo.bands.length ? o.nodeSpacing * 0.8 + 20 : 0;
  const minX = topo.bounds.minX - PAD - bandMargin;
  const minY = topo.bounds.minY - PAD - 30;
  // Wide enough for the title too: a three-device network is narrower than its own heading.
  const width = Math.max(240, o.title.length * 8.4 + 40, topo.bounds.maxX - topo.bounds.minX + PAD * 2 + bandMargin);
  const height = Math.max(160, topo.bounds.maxY - topo.bounds.minY + PAD * 2 + 70);
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${r1(width)}" height="${r1(height)}" viewBox="${r1(minX)} ${r1(minY)} ${r1(width)} ${r1(height)}" font-family="${esc(p.font)}">`,
    `<title>${esc(o.title)}</title>`,
    `<rect x="${r1(minX)}" y="${r1(minY)}" width="${r1(width)}" height="${r1(height)}" fill="${esc(p.background)}"/>`,
    `<text x="${r1(minX + 16)}" y="${r1(minY + 24)}" font-size="14" font-weight="600" fill="${esc(p.text)}">${esc(o.title)}</text>`
  );

  const byId = new Map(topo.nodes.map((n) => [n.id, n]));

  for (const band of topo.bands) {
    const xs = topo.nodes.filter((n) => n.y === band.y).map((n) => n.x);
    if (!xs.length) continue;
    const left = Math.min(...xs) - o.nodeSpacing * 0.5;
    const right = Math.max(...xs) + o.nodeSpacing * 0.5;
    const c = band.segment ? o.colour(band.segment) : p.muted;
    out.push(
      `<line x1="${r1(left)}" y1="${r1(band.y)}" x2="${r1(right)}" y2="${r1(band.y)}" stroke="${esc(c)}" stroke-opacity="0.25" stroke-width="${R * 2 + 16}" stroke-linecap="round"/>`,
      `<text x="${r1(left - 12)}" y="${r1(band.y + 4)}" font-size="11" text-anchor="end" fill="${esc(c)}">${esc(band.label)}</text>`
    );
  }

  for (const e of topo.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const c = b.segment ? o.colour(b.segment) : p.muted;
    out.push(
      `<line x1="${r1(a.x)}" y1="${r1(a.y)}" x2="${r1(b.x)}" y2="${r1(b.y)}" stroke="${esc(c)}" stroke-width="${e.trunk ? 3.5 : 2}"${e.cycle ? ' stroke-dasharray="6 5"' : ""}/>`
    );
  }
  for (const e of topo.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || (e.port === null && e.toPort === null)) continue;
    const label = e.port !== null && e.toPort !== null ? `${e.port}⇄${e.toPort}` : String(e.port ?? e.toPort);
    const x = a.x + (b.x - a.x) * 0.72;
    const y = a.y + (b.y - a.y) * 0.72;
    const w = label.length * 6.4 + 8;
    out.push(
      `<rect x="${r1(x - w / 2)}" y="${r1(y - 8)}" width="${r1(w)}" height="16" rx="3" fill="${esc(p.card)}" stroke="${esc(p.border)}"/>`,
      `<text x="${r1(x)}" y="${r1(y + 4)}" font-size="10" text-anchor="middle" fill="${esc(p.muted)}">${esc(label)}</text>`
    );
  }

  // Labels sit over the links running past them, so each gets a halo in the background colour.
  const halo = ` stroke="${esc(p.background)}" stroke-width="4" stroke-linejoin="round" paint-order="stroke"`;
  for (const n of topo.nodes) {
    const c = o.colour(n.segment);
    const down = n.status === "offline" || n.status === "retired";
    const planned = n.status === "planned";
    out.push(`<g${down ? ' opacity="0.55"' : ""}>`);
    out.push(`<circle cx="${r1(n.x)}" cy="${r1(n.y)}" r="${R}" fill="${esc(p.card)}" stroke="${esc(c)}" stroke-width="2.5"${planned ? ' stroke-dasharray="4 3"' : ""}/>`);
    const icon = o.icon(n.type, n.id);
    if (icon) {
      out.push(
        `<g transform="translate(${r1(n.x - 12)} ${r1(n.y - 12)})" fill="none" stroke="${esc(c)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</g>`
      );
    } else {
      out.push(`<circle cx="${r1(n.x)}" cy="${r1(n.y)}" r="5" fill="${esc(c)}"/>`);
    }
    out.push(`<text x="${r1(n.x)}" y="${r1(n.y + R + 15)}" font-size="12" font-weight="600" text-anchor="middle" fill="${esc(p.text)}"${halo}>${esc(n.title)}</text>`);
    if (n.ip) out.push(`<text x="${r1(n.x)}" y="${r1(n.y + R + 29)}" font-size="10" text-anchor="middle" fill="${esc(p.muted)}"${halo}>${esc(n.ip)}</text>`);
    out.push("</g>");
  }
  out.push("</svg>");
  return out.join("\n");
}
