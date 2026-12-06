// What the network draws, and whether each PoE switch can supply what is hanging off it.
//
// Ordered by what you act on: the budget bars first, because that is the question with a yes/no
// answer and a shopping consequence, then the running cost, then the devices nobody has measured —
// which is what makes every figure above it a floor rather than a total.

import { PowerReadingModal } from "./powerModal";
import {
  classForWatts,
  formatKwh,
  formatMoney,
  formatWatts,
  isPd,
  mainsDraw,
  POE_CLASS_BY_ID,
  poeDraw,
  poeSupplies,
  siteTotal,
  SOURCE_LABEL,
} from "./power";
import { Device } from "./types";
import { ViewContext } from "./viewContext";

export function renderPower(root: HTMLElement, ctx: ViewContext): void {
  const { includeRetired, pencePerKwh, currencySymbol } = ctx.settings;
  const supplies = poeSupplies(ctx.net, includeRetired);
  const total = siteTotal(ctx.net, pencePerKwh, includeRetired);

  renderSupplies(root, ctx, supplies);
  renderRunningCost(root, ctx, total, currencySymbol, pencePerKwh);
  renderDevices(root, ctx);
}

// ── PoE budgets ──────────────────────────────────────────────────────────────

function renderSupplies(root: HTMLElement, ctx: ViewContext, supplies: ReturnType<typeof poeSupplies>): void {
  const section = root.createDiv({ cls: "brewin-lan-powersection" });
  const head = section.createDiv({ cls: "brewin-lan-section-head" });
  head.createSpan({ cls: "brewin-lan-section-title", text: "PoE budgets" });

  if (!supplies.length) {
    section.createDiv({
      cls: "brewin-lan-section-blurb",
      text: "No switch declares a PoE budget yet. Add poe_budget: to one and everything plugged into it is measured against that figure.",
    });
    return;
  }

  section.createDiv({
    cls: "brewin-lan-section-blurb",
    text: "Budget is metered at the switch, not at the device — an 802.3bt class 6 camera receives 51 W but reserves 60 W, the difference being lost in the cable. These bars show the reserved figure, which is the one that runs out.",
  });

  for (const supply of supplies) {
    const card = supply.overBudget ? section.createDiv({ cls: "brewin-lan-poecard is-over" }) : section.createDiv({ cls: "brewin-lan-poecard" });

    const title = card.createDiv({ cls: "brewin-lan-poehead" });
    const link = title.createSpan({ cls: "brewin-lan-link brewin-lan-poename", text: supply.pse.title });
    link.addEventListener("click", () => ctx.open(supply.pse.path));
    if (supply.pse.power.poeStandard) title.createSpan({ cls: "brewin-lan-muted", text: supply.pse.power.poeStandard });
    title.createSpan({
      cls: supply.overBudget ? "brewin-lan-badge is-error" : supply.fraction > 0.8 ? "brewin-lan-badge is-warn" : "brewin-lan-badge",
      text: `${formatWatts(supply.allocated)} of ${formatWatts(supply.budget)}`,
    });

    const bar = card.createDiv({ cls: "brewin-lan-poebar" });
    const fill = bar.createDiv({ cls: `brewin-lan-poebar-fill${supply.overBudget ? " is-over" : supply.fraction > 0.8 ? " is-warn" : ""}` });
    fill.style.width = `${Math.min(100, Math.round(supply.fraction * 100))}%`;

    const facts = card.createDiv({ cls: "brewin-lan-poefacts" });
    facts.createSpan({
      cls: supply.overBudget ? "brewin-lan-over" : "",
      text: supply.overBudget
        ? `${formatWatts(supply.allocated - supply.budget)} over budget`
        : `${formatWatts(supply.headroom)} headroom`,
    });
    if (supply.pse.power.poeMaxPerPort !== null) {
      facts.createSpan({ cls: "brewin-lan-muted", text: `${formatWatts(supply.pse.power.poeMaxPerPort)} max per port` });
    }
    // The line worth reading twice: port capability and budget are different numbers.
    if (supply.pse.power.poeMaxPerPort !== null && supply.budget < supply.pse.power.poeMaxPerPort * 2) {
      const fits = Math.floor(supply.budget / supply.pse.power.poeMaxPerPort);
      facts.createSpan({
        cls: "brewin-lan-muted",
        text: `the budget runs out after ${fits} port${fits === 1 ? "" : "s"} at full draw`,
      });
    }
    if (supply.unknownCount) {
      facts.createSpan({ cls: "brewin-lan-warnline", text: `${supply.unknownCount} load${supply.unknownCount === 1 ? "" : "s"} unrecorded — this is an understatement` });
    }

    if (!supply.loads.length) {
      card.createDiv({ cls: "brewin-lan-hint", text: "Nothing is drawing from it. The whole budget is free." });
      continue;
    }

    const list = card.createDiv({ cls: "brewin-lan-poeloads" });
    for (const load of supply.loads) {
      const row = list.createDiv({ cls: "brewin-lan-poeload" });
      const name = row.createSpan({ cls: "brewin-lan-link", text: load.device.title });
      name.addEventListener("click", () => ctx.open(load.device.path));
      if (load.port !== null) row.createSpan({ cls: "brewin-lan-muted", text: `port ${load.port}` });
      const def = load.device.power.poeClass === null ? undefined : POE_CLASS_BY_ID.get(load.device.power.poeClass);
      if (def) row.createSpan({ cls: "brewin-lan-muted", text: `class ${def.cls} · ${def.shorthand}` });
      row.createSpan({ cls: "brewin-lan-poewatts", text: formatWatts(load.draw.watts) });
      row.createSpan({ cls: "brewin-lan-muted", text: SOURCE_LABEL[load.draw.source] });
      if (load.onNonPoePort) row.createSpan({ cls: "brewin-lan-badge is-error", text: "port has no power" });
      if (load.overPortLimit) row.createSpan({ cls: "brewin-lan-badge is-warn", text: "over per-port limit" });
    }
  }
}

// ── Running cost ─────────────────────────────────────────────────────────────

function renderRunningCost(root: HTMLElement, ctx: ViewContext, total: ReturnType<typeof siteTotal>, symbol: string, rate: number): void {
  const section = root.createDiv({ cls: "brewin-lan-powersection" });
  const head = section.createDiv({ cls: "brewin-lan-section-head" });
  head.createSpan({ cls: "brewin-lan-section-title", text: "Running cost" });
  head.createSpan({ cls: "brewin-lan-muted", text: `at ${rate}p/kWh` });

  const facts = section.createDiv({ cls: "brewin-lan-factrow" });
  const fact = (value: string, label: string, cls = ""): void => {
    const box = facts.createDiv({ cls: "brewin-lan-fact" + (cls ? " " + cls : "") });
    box.createDiv({ cls: "brewin-lan-fact-value", text: value });
    box.createDiv({ cls: "brewin-lan-fact-label", text: label });
  };
  fact(formatWatts(total.totalWatts), "continuous");
  fact(formatKwh(total.kwhPerDay), "per day");
  fact(formatKwh(total.kwhPerYear), "per year");
  fact(formatMoney(total.costPerYear, symbol), "per year");

  const split = section.createDiv({ cls: "brewin-lan-section-blurb" });
  split.setText(
    `${formatWatts(total.mainsWatts)} drawn from the mains across ${total.countedDevices} device${total.countedDevices === 1 ? "" : "s"}, plus ${formatWatts(
      total.poeWatts
    )} handed out over Ethernet. A meter at the wall reads both together, which is why a switch's own watts: should exclude the PoE it supplies.`
  );

  if (total.estimatedDevices) {
    section.createDiv({
      cls: "brewin-lan-warnline",
      text: `${formatWatts(total.estimatedWatts)} of that is estimated rather than measured, across ${total.estimatedDevices} device${
        total.estimatedDevices === 1 ? "" : "s"
      }. Log a meter reading against them and the figure stops being a guess.`,
    });
  }

  if (total.unknownDevices.length) {
    const warn = section.createDiv({ cls: "brewin-lan-warnline" });
    warn.setText(
      `${total.unknownDevices.length} device${total.unknownDevices.length === 1 ? " has" : "s have"} no wattage recorded, so every figure above is a floor rather than a total: `
    );
    for (const device of total.unknownDevices) {
      const link = warn.createSpan({ cls: "brewin-lan-link", text: device.title });
      link.addEventListener("click", () => ctx.open(device.path));
    }
  }
}

// ── Per-device ───────────────────────────────────────────────────────────────

function renderDevices(root: HTMLElement, ctx: ViewContext): void {
  const section = root.createDiv({ cls: "brewin-lan-powersection" });
  const head = section.createDiv({ cls: "brewin-lan-section-head" });
  head.createSpan({ cls: "brewin-lan-section-title", text: "Devices" });

  const devices = ctx.net.devices.filter((d) => ctx.settings.includeRetired || d.status !== "retired");
  // Wider than a phone: it scrolls sideways inside its own box rather than pushing the page.
  const table = section.createDiv({ cls: "brewin-lan-table-scroll" }).createEl("table", { cls: "brewin-lan-table" });
  const hrow = table.createEl("thead").createEl("tr");
  for (const label of ["Device", "Draw", "Where the figure came from", "Measured", ""]) hrow.createEl("th", { text: label });

  const body = table.createEl("tbody");
  for (const device of devices.sort(byDrawDescending)) {
    const pd = isPd(device);
    const draw = pd ? poeDraw(device) : mainsDraw(device);
    const row = body.createEl("tr");

    const nameCell = row.createEl("td");
    const link = nameCell.createSpan({ cls: "brewin-lan-link", text: device.title });
    link.addEventListener("click", () => ctx.open(device.path));
    if (pd) nameCell.createSpan({ cls: "brewin-lan-badge", text: "PoE" });
    if (device.power.poeBudget !== null) nameCell.createSpan({ cls: "brewin-lan-badge", text: "supplies PoE" });

    row.createEl("td", { text: formatWatts(draw.watts) });
    row.createEl("td", { cls: "brewin-lan-muted", text: SOURCE_LABEL[draw.source] });
    row.createEl("td", { cls: "brewin-lan-muted", text: device.power.measuredOn ?? "—" });

    const actions = row.createEl("td");
    const log = actions.createEl("button", { cls: "brewin-lan-chip", text: "Log reading" });
    log.addEventListener("click", () => new PowerReadingModal(ctx.app, ctx.store, device, () => ctx.refresh()).open());
  }

  // A small piece of shopping advice, only where it is actually actionable.
  const unclassified = devices.filter((d) => isPd(d) && d.power.poeClass === null && d.power.poeWatts !== null);
  for (const device of unclassified) {
    const needed = classForWatts(device.power.poeWatts as number);
    if (!needed) continue;
    section.createDiv({
      cls: "brewin-lan-hint",
      text: `${device.title} draws ${formatWatts(device.power.poeWatts)}, which needs at least class ${needed.cls} (${needed.shorthand}, ${needed.standard}).`,
    });
  }
}

function byDrawDescending(a: Device, b: Device): number {
  const value = (d: Device): number => (isPd(d) ? poeDraw(d).watts : mainsDraw(d).watts) ?? -1;
  return value(b) - value(a) || a.title.localeCompare(b.title);
}
