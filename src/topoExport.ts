import { getIcon, Notice } from "obsidian";
import { Topology, INTERNET_ID } from "./topology";
import { topologySvg } from "./topoSvg";
import { typeIcon } from "./deviceTypes";
import { ViewContext } from "./viewContext";

/** A CSS colour (maybe a var()) as the browser resolves it here, so the file needs no theme. */
function resolver(host: HTMLElement): (css: string) => string {
  const cache = new Map<string, string>();
  return (css: string) => {
    const hit = cache.get(css);
    if (hit) return hit;
    // A fresh probe per colour, so an unreadable one can't inherit the last colour's value.
    const probe = host.createDiv({ cls: "brewin-lan-colour-probe" });
    probe.setCssStyles({ color: css });
    const out = getComputedStyle(probe).color || css;
    probe.remove();
    cache.set(css, out);
    return out;
  };
}

function iconMarkup(name: string): string | null {
  const el = getIcon(name);
  return el ? el.innerHTML : null;
}

/** Black on white, whatever the theme: a diagram that is going on paper. */
const PRINT_PALETTE = { background: "#ffffff", text: "#1a1a1a", muted: "#555555", card: "#f3f3f3", border: "#c8c8c8" };

/** The folder a network's saved exports and reports go in. */
export function exportFolder(ctx: ViewContext): string {
  return ctx.net.site.folder || ctx.settings.devicesFolder.split("/").slice(0, -1).join("/") || ctx.settings.devicesFolder;
}

export function diagramSvg(host: HTMLElement, ctx: ViewContext, topo: Topology, mode: string, print = false): string {
  const resolve = resolver(host);
  const style = getComputedStyle(host);
  const svg = topologySvg(topo, {
    palette: print ? { ...PRINT_PALETTE, font: "sans-serif" } : {
      background: resolve("var(--background-primary)"),
      text: resolve("var(--text-normal)"),
      muted: resolve("var(--text-muted)"),
      card: resolve("var(--background-secondary)"),
      border: resolve("var(--background-modifier-border)"),
      font: style.getPropertyValue("--font-interface").trim() || style.fontFamily || "sans-serif",
    },
    colour: (s) => resolve(ctx.colourOf(s)),
    icon: (type, id) => iconMarkup(id === INTERNET_ID ? "cloud" : type === "external" ? "network" : typeIcon(type, ctx.settings.deviceTypes)),
    title: `${ctx.sites.length > 1 ? ctx.net.site.name : ctx.settings.hubNote} · ${mode === "vlan" ? "by VLAN" : "tree"} · ${new Date().toISOString().slice(0, 10)}`,
    nodeSpacing: ctx.settings.nodeSpacing,
  });
  return svg;
}

/** The SVG drawn onto a canvas at twice its size. */
async function toPng(svg: string): Promise<ArrayBuffer> {
  const w = Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? 800);
  const h = Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? 600);
  const img = new Image();
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail(new Error("The diagram couldn't be drawn as an image."));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
  const canvas = createEl("canvas");
  canvas.width = Math.ceil(w * 2);
  canvas.height = Math.ceil(h * 2);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("No canvas to draw on.");
  g.scale(2, 2);
  g.drawImage(img, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
  if (!blob) throw new Error("The image couldn't be encoded.");
  return blob.arrayBuffer();
}

/** Saves the diagram beside the export notes as `Topology (tree).svg` or `.png`, replacing the last one. */
export async function saveDiagram(
  host: HTMLElement,
  ctx: ViewContext,
  topo: Topology,
  mode: string,
  format: "svg" | "png",
  opts: { print?: boolean; name?: string; quiet?: boolean } = {}
): Promise<string | null> {
  try {
    const svg = diagramSvg(host, ctx, topo, mode, opts.print);
    // Beside the network's own devices folder, so each network keeps its own exports.
    const folder = exportFolder(ctx);
    const path = `${folder}/${opts.name ?? `Topology (${mode === "vlan" ? "by VLAN" : "tree"})`}.${format}`;
    const vault = ctx.app.vault;
    const existing = ctx.store.fileFor(path);
    if (format === "svg") {
      if (existing) await vault.modify(existing, svg);
      else await vault.create(path, svg);
    } else {
      const png = await toPng(svg);
      if (existing) await vault.modifyBinary(existing, png);
      else await vault.createBinary(path, png);
    }
    if (!opts.quiet) new Notice(`Saved to ${path}`);
    return path;
  } catch (e) {
    new Notice(e instanceof Error ? e.message : "Couldn't save the diagram.");
    return null;
  }
}
