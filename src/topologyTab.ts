import { neighbourhood, subNetwork } from "./neighbourhood";
import { saveDiagram } from "./topoExport";
import { recentChanges } from "./changelog";
import { cableRuns, runText } from "./runs";
import { Menu, setIcon } from "obsidian";
import { findType, isManageable, typeIcon, typeLabel } from "./deviceTypes";
import { Network, segmentKey, segmentLabel } from "./network";
import { PortModal } from "./portModal";
import { describeTally, formatPortList, formatSpeed, formatSpeeds, linkVerdict, portNumbers, portTallies, resolvePort } from "./ports";
import { StpModal } from "./stpModal";
import { RoutingModal } from "./routingModal";
import { FhrpModal } from "./fhrpModal";
import { describeEntry, fhrpGroups, roleLabel, roleOf } from "./fhrp";
import { analyse, describeRouting, hasRouting, ROUTING_TYPES } from "./routing";
import { neighbourLines, routeLines } from "./routingHealth";
import { channelOf, describeChannel, featureLabel, STP_LABEL } from "./switching";
import { buildTopology, INTERNET_ID, LayoutMode, TopoNode, Topology } from "./topology";
import { ViewContext } from "./viewContext";
import { beginPinch, fitView, midpoint, pinchMove, PinchStart, pointerDistance, Viewport, zoomStep, zoomTo, inflate } from "./viewport";
import { Device } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Kept by the view so panning, zoom and selection survive a re-render from a vault change. */
export interface TopoState {
  mode: LayoutMode;
  pan: { x: number; y: number };
  zoom: number;
  selected: string | null;
  /** Segment key to highlight; everything else dims. */
  highlight: string | null;
  /** Set once the first fit has happened, so a later refresh doesn't yank the view back. */
  fitted: boolean;
  /** A device path: draw only its neighbourhood (its uplinks to the top, and what plugs into it). */
  around: string | null;
}

/** The part of the network the diagram draws: all of it, or one device's neighbourhood. */
export function drawnNetwork(net: Network, state: TopoState): Network {
  if (state.around && !net.byPath.has(state.around)) state.around = null;
  return state.around ? subNetwork(net, neighbourhood(net, state.around)) : net;
}

export function renderTopology(root: HTMLElement, ctx: ViewContext, state: TopoState, onToggleMode: () => void): void {
  const topo = buildTopology(drawnNetwork(ctx.net, state), {
    mode: state.mode,
    nodeSpacing: ctx.settings.nodeSpacing,
    levelSpacing: ctx.settings.levelSpacing,
    showInternet: ctx.settings.showInternet,
    types: ctx.settings.deviceTypes,
    includeRetired: ctx.settings.includeRetired,
  });

  const wrap = root.createDiv({ cls: "brewin-lan-topo-wrap" });
  const stage = wrap.createDiv({ cls: "brewin-lan-stage" });
  stage.tabIndex = 0;
  const world = stage.createDiv({ cls: "brewin-lan-world" });

  if (state.around) {
    const who = ctx.net.byPath.get(state.around);
    const banner = stage.createDiv({ cls: "brewin-lan-around" });
    banner.createSpan({ text: `Around ${who?.title ?? "one device"} · ${topo.nodes.length} shown` });
    const all = banner.createEl("button", { cls: "brewin-lan-chip", text: "Show everything" });
    all.addEventListener("pointerdown", (e) => e.stopPropagation());
    all.addEventListener("click", (e) => {
      e.stopPropagation();
      state.around = null;
      state.fitted = false;
      ctx.refresh();
    });
  }

  if (topo.nodes.length === 0) {
    stage.createDiv({
      cls: "brewin-lan-empty",
      text: "No devices yet. Press ＋ Device to add the router, then hang things off it.",
    });
  }

  // One SVG behind the nodes for the links. It is a 1×1 box with overflow visible, so the lines can
  // be drawn straight in world coordinates without the SVG needing to know how big the diagram is.
  const svg = activeDocument.createElementNS(SVG_NS, "svg");
  svg.addClass("brewin-lan-edges");
  world.appendChild(svg);

  const byId = new Map(topo.nodes.map((n) => [n.id, n]));
  const dimmed = (node: TopoNode): boolean =>
    state.highlight !== null && !(node.segment !== null && segmentKey(node.segment) === state.highlight);

  // ── Bands, in VLAN mode: drawn first so they sit behind everything ──────────
  for (const band of topo.bands) {
    const xs = topo.nodes.filter((n) => n.y === band.y).map((n) => n.x);
    if (xs.length === 0) continue;
    const label = world.createDiv({ cls: "brewin-lan-band-label", text: band.label });
    label.style.left = `${Math.min(...xs) - ctx.settings.nodeSpacing * 0.8}px`;
    label.style.top = `${band.y}px`;
    if (band.segment) label.style.setProperty("--band-colour", ctx.colourOf(band.segment));
    const rule = world.createDiv({ cls: "brewin-lan-band-rule" });
    rule.style.left = `${Math.min(...xs) - ctx.settings.nodeSpacing * 0.5}px`;
    rule.style.top = `${band.y}px`;
    rule.style.width = `${Math.max(...xs) - Math.min(...xs) + ctx.settings.nodeSpacing}px`;
  }

  // ── Links ──────────────────────────────────────────────────────────────────
  for (const edge of topo.edges) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) continue;
    const line = activeDocument.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", String(a.x));
    line.setAttribute("y1", String(a.y));
    line.setAttribute("x2", String(b.x));
    line.setAttribute("y2", String(b.y));
    line.addClass("brewin-lan-edge");
    if (edge.trunk) line.addClass("is-trunk");
    if (edge.cycle) line.addClass("is-cycle");
    if (edge.external) line.addClass("is-external");
    if (dimmed(a) && dimmed(b)) line.addClass("is-dimmed");
    // The link takes the colour of the segment at the far end, which is what makes a VLAN's reach
    // visible along the spine.
    if (b.segment) line.style.stroke = ctx.colourOf(b.segment);
    svg.appendChild(line);

    if (edge.port !== null || edge.toPort !== null) {
      // A bundle shows its members: both ends name a port channel the link lands in.
      const farCh = a.device ? channelOf(a.device.portChannels, edge.port) : null;
      const nearCh = b.device ? channelOf(b.device.portChannels, edge.toPort) : null;
      const farText = farCh ? formatPortList(farCh.ports) : edge.port !== null ? String(edge.port) : null;
      const nearText = nearCh ? formatPortList(nearCh.ports) : edge.toPort !== null ? String(edge.toPort) : null;
      // Both ends when both are known — `24⇄1` reads "their port 24, our port 1".
      const label = farText !== null && nearText !== null ? `${farText}⇄${nearText}` : String(farText ?? nearText);
      const tag = world.createDiv({ cls: "brewin-lan-port-tag", text: label });
      // Two-thirds of the way along, so a switch with eight children doesn't stack its labels.
      tag.style.left = `${a.x + (b.x - a.x) * 0.72}px`;
      tag.style.top = `${a.y + (b.y - a.y) * 0.72}px`;
      if (edge.trunk) tag.addClass("is-trunk");
      if (farCh || nearCh) tag.addClass("is-bundle");
      const ends = [
        farCh ? `Po${farCh.id} (ports ${farText}) on ${a.title}` : edge.port !== null ? `port ${edge.port} on ${a.title}` : null,
        nearCh ? `Po${nearCh.id} (ports ${nearText}) on ${b.title}` : edge.toPort !== null ? `port ${edge.toPort} on ${b.title}` : null,
      ].filter(Boolean);
      // The speed a link will actually run at is the fastest both ends support, which is not the
      // number on either datasheet.
      let speed: string | null = null;
      if (a.device && b.device && edge.port !== null && edge.toPort !== null) {
        const verdict = linkVerdict(resolvePort(b.device, edge.toPort), resolvePort(a.device, edge.port));
        const members = farCh && nearCh ? Math.min(farCh.ports.length, nearCh.ports.length) : 1;
        if (verdict.ok && verdict.speed !== null) {
          speed = members > 1 ? `bundled, ${members} × ${formatSpeed(verdict.speed)} = ${formatSpeed(verdict.speed * members)}` : `runs at ${formatSpeed(verdict.speed)}`;
        }
        else if (!verdict.ok) speed = verdict.reason === "medium" ? "incompatible: optical to electrical" : "incompatible: no shared speed";
      }
      tag.setAttr("aria-label", `${ends.join(" ⇄ ")}${edge.trunk ? " (trunk)" : ""}${speed ? `, ${speed}` : ""}`);
      tag.setAttr("title", `${ends.join("\n⇄ ")}${edge.trunk ? "\ntrunk" : ""}${speed ? `\n${speed}` : ""}`);
    }
  }

  // ── Devices ────────────────────────────────────────────────────────────────
  for (const node of topo.nodes) {
    const el = world.createDiv({ cls: "brewin-lan-node" });
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.dataset.id = node.id;
    if (node.id === state.selected) el.addClass("is-selected");
    if (dimmed(node)) el.addClass("is-dimmed");
    if (node.detached) el.addClass("is-detached");
    if (node.status === "planned") el.addClass("is-planned");
    if (node.status === "offline" || node.status === "retired") el.addClass("is-down");

    const badge = el.createDiv({ cls: "brewin-lan-node-icon" });
    badge.style.setProperty("--node-colour", ctx.colourOf(node.segment));
    setIcon(badge, node.id === INTERNET_ID ? "cloud" : node.external ? (node.external.dir === "out" ? "log-out" : "log-in") : typeIcon(node.type, ctx.settings.deviceTypes));

    const problems = node.device ? ctx.issuesFor(node.device.path) : [];
    const worst = problems.some((p) => p.severity === "error") ? "error" : problems.some((p) => p.severity === "warn") ? "warn" : null;
    if (worst) badge.createSpan({ cls: `brewin-lan-node-flag is-${worst}`, text: "!" });

    const label = el.createDiv({ cls: "brewin-lan-node-label" });
    label.createDiv({ cls: "brewin-lan-node-title", text: node.title });
    if (node.ip) label.createDiv({ cls: "brewin-lan-node-ip", text: node.ip });

    if (node.external) {
      // A device in another network: says which, and opens it there.
      const ext = node.external;
      el.addClass("is-external");
      label.createDiv({ cls: "brewin-lan-node-ip brewin-lan-node-site", text: `${ext.dir === "out" ? "↗" : "↙"} ${ext.siteName}` });
      const what = ext.dir === "out" ? `${node.title} in ${ext.siteName}, the uplink from this network` : `${node.title} in ${ext.siteName}, which plugs in here`;
      el.setAttr("aria-label", `${what}. Open ${ext.siteName}.`);
      el.setAttr("title", `${what}\nTap to open ${ext.siteName}`);
      el.setAttr("role", "button");
      el.tabIndex = 0;
      const go = (e: Event): void => {
        e.stopPropagation();
        ctx.openSite(ext.siteId, ext.path);
      };
      el.addEventListener("click", go);
      el.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go(e);
        }
      });
      continue;
    }

    const detail = [typeLabel(node.type, ctx.settings.deviceTypes), node.ip ?? "no address", node.segment ? segmentLabel(node.segment) : "no segment"];
    el.setAttr("aria-label", `${node.title} — ${detail.join(" · ")}`);
    el.setAttr("title", `${node.title}\n${detail.join("\n")}`);

    if (node.device) {
      el.tabIndex = 0;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        state.selected = node.id;
        ctx.refresh();
      });
      el.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        ctx.open(node.id);
      });
      el.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          ctx.open(node.id);
        }
      });
    }
  }

  stage.addEventListener("click", () => {
    if (state.selected !== null) {
      state.selected = null;
      ctx.refresh();
    }
  });

  const { fit } = bindPanZoom(stage, world, state, topo, () => updateZoomReadout(stage, state));
  renderZoomControls(stage, world, state, fit, onToggleMode, !ctx.settings.exportsOn ? null : (e) => {
    const menu = new Menu();
    for (const format of ["png", "svg"] as const) {
      menu.addItem((i) =>
        i
          .setTitle(format === "png" ? "Save as PNG (for notes and reviews)" : "Save as SVG (sharp at any size)")
          .setIcon(format === "png" ? "image" : "file-code")
          .onClick(() => {
            void saveDiagram(wrap, ctx, topo, state.mode, format).then((path) => {
              if (path) ctx.open(path);
            });
          })
      );
    }
    menu.showAtMouseEvent(e);
  });
  renderLegend(wrap, ctx, state);

  const selected = state.selected === null ? null : ctx.net.byPath.get(state.selected) ?? null;
  if (selected) {
    renderProfile(wrap, ctx, selected, state);
    // The panel takes the lower part of the stage; a device near the bottom would be under it.
    const node = topo.nodes.find((n) => n.id === state.selected);
    if (node) window.requestAnimationFrame(() => keepInView(stage, world, state, node));
  }
}

/** Pan so a node sits inside the visible stage — after the profile panel has shrunk it. */
function keepInView(stage: HTMLElement, world: HTMLElement, state: TopoState, node: TopoNode): void {
  const rect = stage.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const x = state.pan.x + node.x * state.zoom;
  const y = state.pan.y + node.y * state.zoom;
  const margin = 56;
  if (x >= margin && x <= rect.width - margin && y >= margin && y <= rect.height - margin) return;
  state.pan = { x: rect.width / 2 - node.x * state.zoom, y: rect.height / 2 - node.y * state.zoom };
  applyTransform(world, state);
}

function applyTransform(world: HTMLElement, state: TopoState): void {
  world.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
}

function viewOf(state: TopoState): Viewport {
  return { pan: { ...state.pan }, zoom: state.zoom };
}

function store(state: TopoState, view: Viewport, world: HTMLElement, onChange: () => void): void {
  state.pan = view.pan;
  state.zoom = view.zoom;
  applyTransform(world, state);
  onChange();
}

/**
 * Pan, zoom and pinch on the stage.
 *
 * Touch needs three things desktop does not: `touch-action: none`, or the browser claims the
 * gesture as a page scroll and the pointer events stop arriving mid-drag; a two-pointer pinch,
 * since there is no wheel; and a size to fit to, which on a phone is not known for the first frame
 * or two — hence the ResizeObserver rather than a single timeout.
 */
function bindPanZoom(stage: HTMLElement, world: HTMLElement, state: TopoState, topo: Topology, onChange: () => void): { fit: () => void } {
  // `touch-action: none` on the stage (styles.css) is what lets pinch and drag reach these handlers.

  const sizeOf = (): { width: number; height: number } => {
    const rect = stage.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  };

  const fit = (): boolean => {
    if (topo.nodes.length === 0) return true;
    // Half a node's drawn width and height, so every label lands inside the frame.
    const view = fitView(inflate(topo.bounds, 64, 54), sizeOf(), { padding: 24 });
    if (!view) return false;
    store(state, view, world, onChange);
    return true;
  };

  if (state.fitted) {
    applyTransform(world, state);
  } else {
    // Fit as soon as the stage has a size. On mobile the first paint reports zero width, and a
    // fit against that would leave the diagram parked in the corner.
    const observer = new ResizeObserver(() => {
      if (state.fitted) {
        observer.disconnect();
        return;
      }
      if (fit()) {
        state.fitted = true;
        observer.disconnect();
      }
    });
    // No fit yet: the legend and the profile panel are added below the stage after this returns, and
    // shrink it. Fitting now fitted a taller stage than the one shown, so the bottom row of devices
    // landed under the legend. The observer's first report comes after layout, at the real size.
    observer.observe(stage);
    // Belt and braces: never leave an observer watching a pane that never gets a size.
    window.setTimeout(() => observer.disconnect(), 10_000);
  }

  stage.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement).closest(".brewin-lan-node")) return;
    fit();
  });

  // ── Pointers: one to pan, two to pinch ───────────────────────────────────
  //
  // A drag may start anywhere, including on a device — on a phone that is most of the canvas, and
  // a thumb landing on an icon should still move the diagram. What separates a drag from a tap is
  // distance: past a few pixels the gesture becomes a pan and the click it would have produced is
  // swallowed, so nothing gets selected by accident.
  //
  // The pointer is captured only once that threshold is crossed. Capturing on pointerdown would
  // make every click land on the stage instead of the device that was tapped.
  const DRAG_THRESHOLD = 6;
  const pointers = new Map<number, { x: number; y: number }>();
  let last = { x: 0, y: 0 };
  let travelled = 0;
  let dragging = false;
  let suppressClick = false;
  let pinch: PinchStart | null = null;

  const positions = (): { x: number; y: number }[] => [...pointers.values()];
  const localMid = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    // Midpoints are measured inside the stage, since that is the box the transform is relative to.
    const rect = stage.getBoundingClientRect();
    const mid = midpoint(a, b);
    return { x: mid.x - rect.left, y: mid.y - rect.top };
  };

  stage.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest(".brewin-lan-zoom")) return;
    // A mouse's right or middle button should not start a drag; a touch always reports button 0.
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    suppressClick = false;
    travelled = 0;
    dragging = false;

    if (pointers.size === 2) {
      const [a, b] = positions();
      pinch = beginPinch(viewOf(state), pointerDistance(a, b), localMid(a, b));
      // A pinch is never a tap, whatever it started on.
      suppressClick = true;
      return;
    }
    last = { x: e.clientX, y: e.clientY };
  });

  stage.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size >= 2) {
      if (!pinch) return;
      const [a, b] = positions();
      const next = pinchMove(pinch, { distance: pointerDistance(a, b), mid: localMid(a, b) });
      if (next) store(state, next, world, onChange);
      return;
    }

    if (pointers.size !== 1) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    travelled += Math.hypot(dx, dy);
    last = { x: e.clientX, y: e.clientY };
    state.pan.x += dx;
    state.pan.y += dy;
    applyTransform(world, state);

    if (!dragging && travelled > DRAG_THRESHOLD) {
      dragging = true;
      suppressClick = true;
      // Now that it is definitely a drag, follow the finger even when it leaves the stage.
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer may already be gone */
      }
    }
  });

  const release = (e: PointerEvent): void => {
    pointers.delete(e.pointerId);
    // Lifting one finger ends the pinch rather than handing back to a pan mid-gesture; the
    // remaining finger starts a fresh drag from wherever it is now, which is what it looks like.
    pinch = null;
    dragging = false;
    const [only] = positions();
    if (only) last = { ...only };
  };
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);
  stage.addEventListener("lostpointercapture", release);

  // Runs before the device's own handler and before the stage's deselect, so a pan never doubles
  // as a selection.
  stage.addEventListener(
    "click",
    (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true
  );

  // Obsidian's mobile shell reads horizontal swipes as "open the sidebar", which it would do
  // while the diagram is being panned. Keeping touch gestures that start on the stage to the
  // stage is the only way to have both.
  for (const type of ["touchstart", "touchmove"] as const) {
    stage.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  }

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      store(state, zoomTo(viewOf(state), state.zoom * factor, e.clientX - rect.left, e.clientY - rect.top), world, onChange);
    },
    { passive: false }
  );

  stage.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      store(state, zoomStep(viewOf(state), 1, sizeOf()), world, onChange);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      store(state, zoomStep(viewOf(state), -1, sizeOf()), world, onChange);
    } else if (e.key === "0") {
      e.preventDefault();
      fit();
    }
  });

  return { fit: () => void fit() };
}

/**
 * The zoom controls.
 *
 * Buttons rather than gestures alone: a pinch is fiddly on a small screen with one hand, a
 * trackpad's pinch is not always delivered as a wheel event, and "fit" is otherwise a double-tap
 * nobody would guess. They sit over the stage, thumb-sized on mobile.
 */
function renderZoomControls(
  stage: HTMLElement,
  world: HTMLElement,
  state: TopoState,
  fit: () => void,
  onToggleMode: () => void,
  onExport: ((e: MouseEvent) => void) | null
): void {
  const box = stage.createDiv({ cls: "brewin-lan-zoom" });
  const level = () => `${Math.round(state.zoom * 100)}%`;
  let readout: HTMLElement | null = null;
  const update = (): void => readout?.setText(level());

  const button = (label: string, icon: string, onClick: (e: MouseEvent) => void): void => {
    const el = box.createEl("button", { cls: "brewin-lan-zoom-btn" });
    setIcon(el, icon);
    el.setAttr("aria-label", label);
    el.setAttr("title", label);
    // Pointer events on the stage would otherwise read a tap on the button as the start of a pan.
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick(e);
      update();
    });
  };

  const sizeOf = () => {
    const rect = stage.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  };

  button("Zoom in", "plus", () => store(state, zoomStep(viewOf(state), 1, sizeOf()), world, update));
  readout = box.createDiv({ cls: "brewin-lan-zoom-level", text: level() });
  button("Zoom out", "minus", () => store(state, zoomStep(viewOf(state), -1, sizeOf()), world, update));
  button("Fit the whole network", "maximize", () => {
    fit();
    update();
  });
  // The layout lives with the other ways of looking at the diagram, not in the toolbar.
  box.createDiv({ cls: "brewin-lan-zoom-sep" });
  button(state.mode === "tree" ? "Show as VLAN bands" : "Show as a tree", state.mode === "tree" ? "rows-3" : "git-fork", onToggleMode);
  if (onExport) button("Save the diagram as an image", "image-down", onExport);
}

function renderLegend(wrap: HTMLElement, ctx: ViewContext, state: TopoState): void {
  const legend = wrap.createDiv({ cls: "brewin-lan-legend" });
  for (const segment of ctx.net.segments) {
    const key = segmentKey(segment);
    const count = ctx.net.placements.filter((p) => p.segment !== null && segmentKey(p.segment) === key).length;
    const chip = legend.createDiv({ cls: "brewin-lan-legend-chip" + (state.highlight === key ? " is-on" : "") });
    chip.createSpan({ cls: "brewin-lan-swatch" }).style.background = ctx.colourOf(segment);
    chip.createSpan({ text: segmentLabel(segment) });
    chip.createSpan({ cls: "brewin-lan-legend-count", text: String(count) });
    chip.setAttr("role", "button");
    chip.setAttr("aria-label", `Highlight ${segmentLabel(segment)}`);
    chip.addEventListener("click", () => {
      state.highlight = state.highlight === key ? null : key;
      ctx.refresh();
    });
  }
  if (ctx.net.segments.length === 0) {
    legend.createSpan({ cls: "brewin-lan-legend-empty", text: "No VLANs or subnets defined yet — add one from ＋." });
  }
}

/** The device profile: everything the notes know, in one panel, with the fixes one click away. */
function renderProfile(wrap: HTMLElement, ctx: ViewContext, device: Device, state: TopoState): void {
  const panel = wrap.createDiv({ cls: "brewin-lan-profile" });
  const head = panel.createDiv({ cls: "brewin-lan-profile-head" });
  const icon = head.createDiv({ cls: "brewin-lan-profile-icon" });
  setIcon(icon, typeIcon(device.type, ctx.settings.deviceTypes));
  const heading = head.createDiv();
  const titleRow = heading.createDiv({ cls: "brewin-lan-profile-title" });
  titleRow.createSpan({ text: device.title });
  titleRow.createSpan({ cls: `brewin-lan-status is-${device.status}`, text: device.status });
  heading.createDiv({
    cls: "brewin-lan-profile-sub",
    text: [
      typeLabel(device.type, ctx.settings.deviceTypes),
      device.managed === null ? null : device.managed ? "managed" : "unmanaged",
      device.hostname,
      device.location,
    ]
      .filter(Boolean)
      .join(" · "),
  });
  const tools = head.createDiv({ cls: "brewin-lan-profile-tools" });
  const edit = tools.createEl("button", { cls: "brewin-lan-icon-btn" });
  setIcon(edit, "pencil");
  edit.setAttr("aria-label", `Edit ${device.title}`);
  edit.addEventListener("click", () => ctx.edit(device));
  const around = tools.createEl("button", { cls: "brewin-lan-icon-btn" + (state.around === device.path ? " is-on" : "") });
  setIcon(around, "focus");
  around.setAttr("aria-label", state.around === device.path ? "Show the whole network" : `Show only what's around ${device.title}`);
  around.addEventListener("click", () => {
    state.around = state.around === device.path ? null : device.path;
    state.fitted = false;
    ctx.refresh();
  });
  const open = tools.createEl("button", { cls: "brewin-lan-icon-btn" });
  setIcon(open, "file-text");
  open.setAttr("aria-label", `Open ${device.title}'s note`);
  open.addEventListener("click", () => ctx.open(device.path));

  // Interfaces
  const table = panel.createEl("table", { cls: "brewin-lan-table brewin-lan-iface-table" });
  const header = table.createEl("thead").createEl("tr");
  ["Interface", "Address", "Segment", "How", "MAC"].forEach((h) => header.createEl("th", { text: h }));
  const body = table.createEl("tbody");
  if (device.ifaces.length === 0) body.createEl("tr").createEl("td", { attr: { colspan: "5" }, text: "No addresses recorded." });
  for (const iface of device.ifaces) {
    const placement = ctx.net.placements.find((p) => p.device.path === device.path && p.iface === iface);
    const row = body.createEl("tr");
    row.createEl("td", { text: iface.name });
    row.createEl("td", { text: iface.ip === null ? "—" : iface.prefix === null ? iface.ip : `${iface.ip}/${iface.prefix}` });
    const segCell = row.createEl("td");
    if (placement?.segment) {
      segCell.createSpan({ cls: "brewin-lan-swatch" }).style.background = ctx.colourOf(placement.segment);
      segCell.createSpan({ text: segmentLabel(placement.segment) });
    } else {
      segCell.createSpan({ cls: "brewin-lan-muted", text: "none" });
    }
    // Marked empty so a phone can drop them: "MAC —" on every line is noise, not information.
    row.createEl("td", { text: iface.assign === "unknown" ? "—" : iface.assign, cls: iface.assign === "unknown" ? "is-empty" : undefined });
    row.createEl("td", { text: iface.mac ?? "—", cls: iface.mac ? undefined : "is-empty" });
    if (iface.note) {
      const noteRow = body.createEl("tr", { cls: "brewin-lan-iface-note" });
      noteRow.createEl("td", { attr: { colspan: "5" }, text: iface.note });
    }
  }

  // Where it plugs in, and what plugs into it
  const links = panel.createDiv({ cls: "brewin-lan-profile-links" });
  const parent = ctx.net.devices.find((d) => d.title.toLowerCase() === (device.uplink ?? "").toLowerCase());
  const uplinkRow = links.createDiv({ cls: "brewin-lan-kv" });
  uplinkRow.createSpan({ cls: "brewin-lan-k", text: "Uplink" });
  if (parent) {
    const link = uplinkRow.createSpan({ cls: "brewin-lan-link", text: parent.title });
    link.addEventListener("click", () => ctx.focus(parent.path));
    // Named rather than abbreviated here, because this is the one place with room to be plain
    // about which end is which.
    const ends = [
      device.uplinkPort !== null ? `port ${device.uplinkPort} on ${parent.title}` : null,
      device.localPort !== null ? `port ${device.localPort} here` : null,
    ].filter(Boolean);
    if (ends.length) uplinkRow.createSpan({ cls: "brewin-lan-muted", text: ` · ${ends.join(" ⇄ ")}` });
  } else {
    uplinkRow.createSpan({ cls: "brewin-lan-muted", text: device.uplink ? `${device.uplink} — no such device` : "none" });
  }
  // The cable, end to end, when anything about it is written down.
  const run = device.cable || device.patch ? cableRuns(ctx.net).find((r) => r.device.path === device.path) : undefined;
  if (run) {
    const cableRow = links.createDiv({ cls: "brewin-lan-kv" });
    cableRow.createSpan({ cls: "brewin-lan-k", text: "Cable" });
    cableRow.createSpan({ cls: "brewin-lan-mono", text: runText(run) });
  }

  renderLayer3(panel, ctx, device);
  if (findType(device.type, ctx.settings.deviceTypes).hosts) renderPortMap(panel, ctx, device);

  if (device.services.length) {
    const row = links.createDiv({ cls: "brewin-lan-kv" });
    row.createSpan({ cls: "brewin-lan-k", text: "Services" });
    row.createSpan({ text: device.services.join(" · ") });
  }
  if (device.notes) {
    const row = links.createDiv({ cls: "brewin-lan-kv" });
    row.createSpan({ cls: "brewin-lan-k", text: "Purpose" });
    row.createSpan({ text: device.notes });
  }

  // What changed and when: the last few, newest first; the rest are in the note.
  if (device.changes.length) {
    const box = panel.createDiv({ cls: "brewin-lan-profile-changes" });
    box.createDiv({ cls: "brewin-lan-k", text: "Changes" });
    for (const c of recentChanges(device.changes, 5)) {
      const row = box.createDiv({ cls: "brewin-lan-change" });
      row.createSpan({ cls: "brewin-lan-change-date", text: c.date ?? "—" });
      row.createSpan({ text: c.text });
    }
    if (device.changes.length > 5) {
      const more = box.createDiv({ cls: "brewin-lan-link brewin-lan-change-more", text: `${device.changes.length - 5} earlier in the note` });
      more.addEventListener("click", () => ctx.open(device.path));
    }
  }

  const problems = ctx.issuesFor(device.path);
  if (problems.length) {
    const box = panel.createDiv({ cls: "brewin-lan-profile-issues" });
    for (const issue of problems) {
      const row = box.createDiv({ cls: "brewin-lan-issue" });
      row.createSpan({ cls: `brewin-lan-dot is-${issue.severity}` });
      row.createSpan({ text: issue.message });
    }
  }
}

/** Which devices' routing tables are unfolded, so a vault change doesn't fold them again. */
const openTables = new Set<string>();

/** Routing and gateway redundancy: a chip each to edit, then the table they add up to. */
function renderLayer3(panel: HTMLElement, ctx: ViewContext, device: Device): void {
  if (!ROUTING_TYPES.includes(device.type) && !hasRouting(device.routing) && device.fhrp.length === 0) return;
  const box = panel.createDiv({ cls: "brewin-lan-l3" });
  const chips = box.createDiv({ cls: "brewin-lan-l2" });
  const desc = describeRouting(device.routing);
  const rc = chips.createEl("button", { cls: "brewin-lan-chip", text: desc ? `Routing: ${desc}` : "Routing: not recorded" });
  rc.setAttr("aria-label", `Edit routing on ${device.title}`);
  rc.addEventListener("click", () => new RoutingModal(ctx.app, ctx.store, ctx.net, device, () => ctx.refresh()).open());
  const groups = fhrpGroups(ctx.net);
  const openFhrp = () => new FhrpModal(ctx.app, ctx.store, ctx.net, device, () => ctx.refresh()).open();
  for (const e of device.fhrp) {
    const role = roleOf(groups, device, e);
    const chip = chips.createEl("button", { cls: "brewin-lan-chip", text: `${describeEntry(e)}${role ? ` · ${roleLabel(role.group.protocol, role.role)}` : ""}` });
    chip.setAttr("aria-label", `Edit gateway redundancy on ${device.title}`);
    chip.addEventListener("click", openFhrp);
  }
  if (device.fhrp.length === 0) {
    const chip = chips.createEl("button", { cls: "brewin-lan-chip", text: "Gateway redundancy: none" });
    chip.setAttr("aria-label", `Add HSRP, VRRP or GLBP on ${device.title}`);
    chip.addEventListener("click", openFhrp);
  }

  const a = analyse(ctx.net);
  const lines = routeLines(a, device);
  const neighbours = neighbourLines(a, device);
  if (!lines.length && !neighbours.length) return;
  const details = box.createEl("details", { cls: "brewin-lan-routes" });
  details.open = openTables.has(device.path);
  details.addEventListener("toggle", () => void (details.open ? openTables.add(device.path) : openTables.delete(device.path)));
  const up = neighbours.filter((n) => n.ok).length;
  details.createEl("summary", { text: `Routing table · ${lines.length} route${lines.length === 1 ? "" : "s"}${neighbours.length ? ` · ${up} of ${neighbours.length} neighbour${neighbours.length === 1 ? "" : "s"} up` : ""}` });
  for (const n of neighbours) {
    const row = details.createDiv({ cls: "brewin-lan-neighbour" + (n.ok ? "" : " is-down") });
    row.createSpan({ cls: "brewin-lan-neighbour-mark", text: n.ok ? "✓ up" : "✗ down" });
    row.createSpan({ text: n.text });
  }
  const table = details.createDiv({ cls: "brewin-lan-route-lines" });
  for (const l of lines) table.createDiv({ text: l });
  details.createDiv({ cls: "brewin-lan-muted", text: "C connected · S static · O OSPF · D EIGRP · B BGP · [distance/metric], metric in hops (AS-path length for BGP)." });
}

/** A switch's ports, occupancy derived from who says they plug into them. */
function renderPortMap(panel: HTMLElement, ctx: ViewContext, device: Device): void {
  const count = device.ports;
  const box = panel.createDiv({ cls: "brewin-lan-ports" });
  const head = box.createDiv({ cls: "brewin-lan-ports-head" });
  head.createSpan({ text: count === null ? "Ports (count not recorded)" : `Ports — ${count}` });
  // The inventory as a datasheet would put it: "8 × 1G RJ45 · 3 × 1G/2.5G RJ45 · 1 × 10G SFP+".
  const tallies = portTallies(device).filter((p) => p.speeds.length || p.connector || p.medium);
  if (tallies.length) head.createSpan({ cls: "brewin-lan-muted", text: ` · ${tallies.map(describeTally).join(" · ")}` });

  // Bundles and spanning tree: a line each, the channel opening its first port to edit.
  if (device.portChannels.length || isManageable(device.type, ctx.settings.deviceTypes)) {
    const l2 = box.createDiv({ cls: "brewin-lan-l2" });
    for (const ch of device.portChannels) {
      const chip = l2.createEl("button", { cls: "brewin-lan-chip brewin-lan-po", text: describeChannel(ch, formatPortList) });
      chip.setAttr("aria-label", `Edit port channel ${ch.id}`);
      chip.addEventListener("click", () => new PortModal(ctx.app, ctx.store, device, ch.ports[0], () => ctx.refresh()).open());
    }
    if (isManageable(device.type, ctx.settings.deviceTypes) && device.managed !== false) {
      const stp = device.stp;
      const text = stp.mode || stp.priority !== null ? `Spanning tree: ${[stp.mode ? STP_LABEL[stp.mode] : null, stp.priority !== null ? `priority ${stp.priority}` : null].filter(Boolean).join(", ")}` : "Spanning tree: not recorded";
      const chip = l2.createEl("button", { cls: "brewin-lan-chip", text });
      chip.setAttr("aria-label", `Edit spanning tree on ${device.title}`);
      chip.addEventListener("click", () => new StpModal(ctx.app, ctx.store, device, () => ctx.refresh()).open());
    }
  }
  const children = ctx.net.devices.filter((d) => (d.uplink ?? "").toLowerCase() === device.title.toLowerCase());
  // Both ends of every link that touches this device: what plugs in, and the port it uses to plug
  // into something else. The second is the half that used to be invisible — a switch's own uplink
  // port looked free, and the address map would happily offer it to a laptop.
  const claimed = new Map<number, { title: string; path: string; uplink: boolean }[]>();
  const claim = (port: number, entry: { title: string; path: string; uplink: boolean }): void =>
    void claimed.set(port, [...(claimed.get(port) ?? []), entry]);
  // A link bundled at both ends takes every member of this end's port channel.
  const members = (port: number, otherEndBundled: boolean): number[] => (otherEndBundled ? channelOf(device.portChannels, port)?.ports ?? [port] : [port]);
  for (const child of children) {
    if (child.uplinkPort === null) continue;
    const bundled = !!channelOf(child.portChannels, child.localPort);
    for (const p of members(child.uplinkPort, bundled)) claim(p, { title: child.title, path: child.path, uplink: false });
  }
  if (device.localPort !== null && device.uplink) {
    const parent = ctx.net.devices.find((d) => d.title.toLowerCase() === (device.uplink ?? "").toLowerCase());
    const bundled = !!parent && !!channelOf(parent.portChannels, device.uplinkPort);
    for (const p of members(device.localPort, bundled)) claim(p, { title: `↑ ${device.uplink}`, path: parent?.path ?? device.path, uplink: true });
  }

  const grid = box.createDiv({ cls: "brewin-lan-port-grid" });
  const ports = [...new Set([...portNumbers(device), ...claimed.keys()])].sort((a, b) => a - b);
  for (const port of ports) {
    const resolved = resolvePort(device, port);
    const on = claimed.get(port) ?? [];
    const cell = grid.createDiv({ cls: "brewin-lan-port" });
    if (on.length > 1) cell.addClass("is-conflict");
    else if (on.length === 1) cell.addClass("is-used");
    if (resolved.mode === "trunk") cell.addClass("is-trunk");
    if (resolved.poe) cell.addClass("is-poe");
    if (resolved.medium === "fibre") cell.addClass("is-fibre");
    if (count !== null && port > count) cell.addClass("is-phantom");
    if (on.some((o) => o.uplink)) cell.addClass("is-uplink");
    if (resolved.shutdown) cell.addClass("is-shut");

    const no = cell.createSpan({ cls: "brewin-lan-port-no", text: String(port) });
    if (resolved.channel) no.createSpan({ cls: "brewin-lan-port-po", text: ` Po${resolved.channel.id}` });
    cell.createSpan({ cls: "brewin-lan-port-name", text: on.map((d) => d.title).join(" + ") || resolved.label || "" });
    // What the port *is*, under what is plugged into it.
    const spec = [resolved.speeds.length ? formatSpeeds(resolved.speeds) : null, resolved.standard ?? resolved.connector ?? resolved.medium ?? null].filter(Boolean).join(" ");
    if (spec) cell.createSpan({ cls: "brewin-lan-port-spec", text: spec });

    const bits = [
      resolved.mode === "trunk"
        ? `trunk, native ${resolved.vlan ?? "?"}${resolved.allowed.length ? `, allowed ${resolved.allowed.join("/")}` : ""}`
        : resolved.vlan
          ? `access VLAN ${resolved.vlan}`
          : null,
      resolved.speeds.length ? `capable of ${formatSpeeds(resolved.speeds)}` : null,
      resolved.medium ? (resolved.medium === "fibre" ? "optical" : "electrical") : null,
      resolved.connector,
      resolved.standard,
      resolved.poe ? "PoE" : null,
      resolved.channel ? `in port channel ${resolved.channel.id}${resolved.channel.protocol ? ` (${resolved.channel.protocol.toUpperCase()}${resolved.channel.mode ? ` ${resolved.channel.mode}` : ""})` : ""}` : null,
      resolved.voiceVlan !== null ? `voice VLAN ${resolved.voiceVlan}` : null,
      resolved.features.length ? resolved.features.map(featureLabel).join(", ") : null,
      resolved.shutdown ? "shut down" : null,
      count !== null && port > count ? "beyond the port count" : null,
    ].filter(Boolean);
    cell.setAttr(
      "title",
      `Port ${port}${on.length ? ` — ${on.map((d) => d.title).join(", ")}` : " — free"}${bits.length ? `\n${bits.join("\n")}` : ""}\n\nClick to edit`
    );
    cell.addEventListener("click", () => new PortModal(ctx.app, ctx.store, device, port, () => ctx.refresh()).open());
  }
  if (ports.length === 0) {
    const empty = box.createDiv({ cls: "brewin-lan-muted", text: "No ports recorded. " });
    empty.createEl("button", { cls: "brewin-lan-chip", text: "Describe them" }).addEventListener("click", () => {
      new PortModal(ctx.app, ctx.store, device, 1, () => ctx.refresh()).open();
    });
  }
}

/** Keeps the readout honest when the zoom changes by gesture rather than by button. */
function updateZoomReadout(stage: HTMLElement, state: TopoState): void {
  const readout = stage.querySelector(".brewin-lan-zoom-level");
  if (readout) readout.textContent = `${Math.round(state.zoom * 100)}%`;
}
