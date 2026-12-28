import { planSegmentMove, planUplinkMove } from "./bulk";
import { panelPorts, runText } from "./runs";
import { Notice, setIcon } from "obsidian";
import { iconBtn } from "./bar";
import { findType, typeIcon, typeLabel } from "./deviceTypes";
import { compareIps } from "./ip";
import { linkPorts, segmentKey, segmentLabel } from "./network";
import { ViewContext } from "./viewContext";
import { Device, DeviceStatus } from "./types";

export interface DeviceFilters {
  search: string;
  type: string;
  segment: string;
  status: string;
  sort: "name" | "ip" | "type" | "status";
  /** Ticking rows to change several at once. */
  selecting: boolean;
  picked: string[];
  /** The type, segment, status and order pickers are unfolded. */
  open: boolean;
}

export const DEFAULT_FILTERS: DeviceFilters = { search: "", type: "", segment: "", status: "", sort: "ip", selecting: false, picked: [], open: false };

/** The inventory: every device, filterable, with the things worth scanning for in columns. */
export function renderDevices(root: HTMLElement, ctx: ViewContext, filters: DeviceFilters): void {
  const bar = root.createDiv({ cls: "brewin-lan-filterbar" });

  const search = bar.createEl("input", { type: "search", cls: "brewin-lan-search", placeholder: "Search name, address, MAC…" });
  search.value = filters.search;

  const chosen = [filters.type, filters.segment, filters.status].filter(Boolean).length;
  const filterBtn = iconBtn(bar, "sliders-horizontal", "Filter and sort", () => {
    filters.open = !filters.open;
    fold.toggleClass("is-open", filters.open);
    filterBtn.setAttr("aria-expanded", String(filters.open));
  }, "brewin-lan-bar-btn");
  filterBtn.setAttr("aria-expanded", String(filters.open));
  filterBtn.toggleClass("is-on", chosen > 0);
  const selectBtn = iconBtn(bar, filters.selecting ? "x" : "list-checks", filters.selecting ? "Stop selecting" : "Select several devices to change at once", () => {
    filters.selecting = !filters.selecting;
    filters.picked = [];
    ctx.refresh();
  }, "brewin-lan-bar-btn");
  selectBtn.toggleClass("is-on", filters.selecting);
  const fold = root.createDiv({ cls: "brewin-lan-fold" + (filters.open ? " is-open" : "") });

  const typeSelect = fold.createEl("select", { cls: "dropdown", attr: { "aria-label": "Type" } });
  typeSelect.createEl("option", { value: "", text: "Any type" });
  for (const type of ctx.settings.deviceTypes) {
    if (!ctx.net.devices.some((d) => d.type === type.id)) continue;
    typeSelect.createEl("option", { value: type.id, text: type.label });
  }
  typeSelect.value = filters.type;

  const segSelect = fold.createEl("select", { cls: "dropdown", attr: { "aria-label": "Segment" } });
  segSelect.createEl("option", { value: "", text: "Any segment" });
  ctx.net.segments.forEach((s) => segSelect.createEl("option", { value: segmentKey(s), text: segmentLabel(s) }));
  segSelect.createEl("option", { value: "::none", text: "No segment" });
  segSelect.value = filters.segment;

  const statusSelect = fold.createEl("select", { cls: "dropdown", attr: { "aria-label": "Status" } });
  statusSelect.createEl("option", { value: "", text: "Any status" });
  ["active", "planned", "offline", "retired"].forEach((s) => statusSelect.createEl("option", { value: s, text: s }));
  statusSelect.value = filters.status;

  const sortSelect = fold.createEl("select", { cls: "dropdown", attr: { "aria-label": "Order" } });
  for (const [v, t] of [["ip", "By address"], ["name", "By name"], ["type", "By type"], ["status", "By status"]]) sortSelect.createEl("option", { value: v, text: t });
  sortSelect.value = filters.sort;

  const count = root.createDiv({ cls: "brewin-lan-filter-count" });
  const bulkBar = filters.selecting ? root.createDiv({ cls: "brewin-lan-bulkbar" }) : null;

  const table = root.createEl("table", { cls: "brewin-lan-table brewin-lan-device-table" });
  const head = table.createEl("thead").createEl("tr");
  // `secondary` columns are dropped on a narrow screen rather than pushing the table into a
  // sideways scroll — a phone can spare the MAC and the room, not the address.
  const columns: { label: string; sort?: DeviceFilters["sort"]; secondary?: boolean }[] = [
    ...(filters.selecting ? [{ label: "" }] : []),
    { label: "" },
    { label: "Device", sort: "name" },
    { label: "Type", sort: "type" },
    { label: "Address", sort: "ip" },
    { label: "Segment" },
    { label: "MAC", secondary: true },
    { label: "Plugged into" },
    { label: "Where", secondary: true },
    { label: "Status", sort: "status" },
    { label: "" },
  ];
  const body = table.createEl("tbody");

  // What to do with the ticked rows: move them to a segment or an uplink, or set their status.
  const drawBulk = (): void => {
    if (!bulkBar) return;
    bulkBar.empty();
    const picked = filters.picked.map((p) => ctx.net.byPath.get(p)).filter((d): d is Device => !!d);
    bulkBar.createSpan({ cls: "brewin-lan-bulk-count", text: picked.length ? `${picked.length} selected` : "Tick the devices to move" });
    if (!picked.length) return;
    const menu = (label: string, options: [string, string][], run: (value: string) => Promise<string>) => {
      const sel = bulkBar.createEl("select", { cls: "dropdown brewin-lan-bulk-select" });
      sel.setAttr("aria-label", label);
      sel.createEl("option", { value: "", text: label });
      for (const [v, t] of options) sel.createEl("option", { value: v, text: t });
      sel.addEventListener("change", () => {
        if (!sel.value) return;
        sel.disabled = true;
        void run(sel.value).then((msg) => {
          new Notice(msg);
          filters.picked = [];
          ctx.store.invalidate();
          ctx.refresh();
        });
      });
    };
    menu(
      "Move to segment…",
      ctx.net.segments.map((s) => [segmentKey(s), segmentLabel(s)]),
      async (key) => {
        const segment = ctx.net.segments.find((s) => segmentKey(s) === key);
        if (!segment) return "That segment has gone.";
        const plan = planSegmentMove(ctx.net, picked, segment);
        for (const m of plan) {
          if (m.problem) continue;
          if (m.address) await ctx.store.setAddress(m.device, m.address);
          await ctx.store.setVlan(m.device, m.vlan);
        }
        const moved = plan.filter((m) => !m.problem);
        const renumbered = moved.filter((m) => m.address).length;
        const left = plan.filter((m) => m.problem).map((m) => `${m.device.title} (${m.problem})`);
        return `Moved ${moved.length} to ${segmentLabel(segment)}${renumbered ? `, ${renumbered} with a new address` : ""}.${left.length ? ` Left: ${left.join(", ")}.` : ""}`;
      }
    );
    const hosts = ctx.net.devices.filter((d) => findType(d.type, ctx.settings.deviceTypes).hosts && d.status !== "retired");
    menu(
      "Move to uplink…",
      hosts.map((h) => [h.path, h.title]),
      async (path) => {
        const host = ctx.net.byPath.get(path);
        if (!host) return "That device has gone.";
        const plan = planUplinkMove(ctx.net, picked, host);
        for (const m of plan) if (!m.problem) await ctx.store.setUplink(m.device, host.title, null, m.device.localPort);
        const left = plan.filter((m) => m.problem).map((m) => `${m.device.title} (${m.problem})`);
        return `${plan.length - left.length} now hang off ${host.title}, ports cleared: set each in its Edit window.${left.length ? ` Left: ${left.join(", ")}.` : ""}`;
      }
    );
    menu(
      "Set status…",
      (["active", "planned", "offline", "retired"] as const).map((s) => [s, s]),
      async (status) => {
        for (const d of picked) await ctx.store.setStatus(d, status as DeviceStatus);
        return `${picked.length} set to ${status}.`;
      }
    );
  };

  const draw = (): void => {
    body.empty();
    const rows = select(ctx, filters);
    count.setText(rows.length === ctx.net.devices.length ? `${rows.length} devices` : `${rows.length} of ${ctx.net.devices.length} devices`);
    filterBtn.toggleClass("is-on", !!(filters.type || filters.segment || filters.status));
    if (rows.length === 0) {
      body.createEl("tr").createEl("td", { attr: { colspan: String(columns.length) }, cls: "brewin-lan-muted", text: "Nothing matches." });
      return;
    }
    drawBulk();
    for (const device of rows) {
      const tr = body.createEl("tr");
      if (filters.selecting) {
        const cell = tr.createEl("td", { cls: "brewin-lan-cell-pick" });
        // The label is the target, so a thumb doesn't have to land on a 24 px box.
        const box = cell.createEl("label", { cls: "brewin-lan-pick" }).createEl("input", { type: "checkbox" });
        box.checked = filters.picked.includes(device.path);
        box.setAttr("aria-label", `Select ${device.title}`);
        box.addEventListener("change", () => {
          filters.picked = box.checked ? [...filters.picked, device.path] : filters.picked.filter((p) => p !== device.path);
          drawBulk();
        });
      }
      const problems = ctx.issuesFor(device.path);
      const worst = problems.some((p) => p.severity === "error") ? "error" : problems.some((p) => p.severity === "warn") ? "warn" : null;

      const iconCell = tr.createEl("td", { cls: "brewin-lan-cell-icon" });
      const icon = iconCell.createDiv({ cls: "brewin-lan-row-icon" });
      setIcon(icon, typeIcon(device.type, ctx.settings.deviceTypes));
      if (worst) {
        const dot = iconCell.createSpan({ cls: `brewin-lan-dot is-${worst}` });
        dot.setAttr("aria-label", problems.map((p) => p.message).join("\n"));
        dot.setAttr("title", problems.map((p) => p.message).join("\n"));
      }

      const nameCell = tr.createEl("td", { cls: "brewin-lan-cell-name" });
      const link = nameCell.createSpan({ cls: "brewin-lan-link", text: device.title });
      link.addEventListener("click", () => ctx.open(device.path));

      const typeCell = tr.createEl("td", { cls: "brewin-lan-cell-type" });
      typeCell.createSpan({ text: typeLabel(device.type, ctx.settings.deviceTypes) });
      // Only shown when the note says so: "not recorded" must not read as "unmanaged".
      if (device.managed !== null) {
        typeCell.createSpan({ cls: "brewin-lan-muted", text: device.managed ? " · managed" : " · unmanaged" });
      }

      const addressCell = tr.createEl("td", { cls: "brewin-lan-mono brewin-lan-cell-address" });
      const addressed = device.ifaces.filter((i) => i.ip !== null);
      if (addressed.length === 0) addressCell.createSpan({ cls: "brewin-lan-muted", text: "no address" });
      addressed.forEach((iface, i) => {
        if (i > 0) addressCell.createEl("br");
        addressCell.createSpan({ text: iface.prefix === null ? (iface.ip as string) : `${iface.ip}/${iface.prefix}` });
        if (addressed.length > 1) addressCell.createSpan({ cls: "brewin-lan-muted", text: ` ${iface.name}` });
      });

      const segCell = tr.createEl("td", { cls: "brewin-lan-cell-segment" });
      const segments = [...new Set(ctx.net.placements.filter((p) => p.device.path === device.path && p.segment).map((p) => p.segment))];
      if (segments.length === 0) segCell.addClass("is-empty");
      segments.forEach((segment) => {
        const chip = segCell.createDiv({ cls: "brewin-lan-segchip" });
        chip.createSpan({ cls: "brewin-lan-swatch" }).style.background = ctx.colourOf(segment);
        chip.createSpan({ text: segment ? segmentLabel(segment) : "" });
      });

      tr.createEl("td", { cls: "brewin-lan-mono brewin-lan-col-secondary", text: device.ifaces.find((i) => i.mac)?.mac ?? "" });

      const uplinkCell = tr.createEl("td", { cls: "brewin-lan-cell-uplink" });
      if (device.uplink) {
        const parent = ctx.net.devices.find((d) => d.title.toLowerCase() === (device.uplink ?? "").toLowerCase());
        const text = device.uplink + linkPorts(device);
        if (parent) {
          const up = uplinkCell.createSpan({ cls: "brewin-lan-link", text });
          up.addEventListener("click", () => ctx.focus(parent.path));
        } else {
          uplinkCell.createSpan({ cls: "brewin-lan-broken", text });
        }
      } else {
        uplinkCell.addClass("is-empty");
      }

      tr.createEl("td", { cls: "brewin-lan-col-secondary", text: device.location ?? "" });
      tr.createEl("td", { cls: "brewin-lan-cell-status" }).createSpan({ cls: `brewin-lan-status is-${device.status}`, text: device.status });
      iconBtn(tr.createEl("td", { cls: "brewin-lan-cell-locate" }), "locate-fixed", `Show ${device.title} on the map`, () => ctx.focus(device.path), "brewin-lan-locate");
    }
  };

  columns.forEach((column) => {
    const th = head.createEl("th", { text: column.label, cls: column.secondary ? "brewin-lan-col-secondary" : undefined });
    if (!column.sort) return;
    th.addClass("is-sortable");
    if (filters.sort === column.sort) th.addClass("is-sorted");
    th.addEventListener("click", () => {
      filters.sort = column.sort as DeviceFilters["sort"];
      sortSelect.value = filters.sort;
      head.findAll("th").forEach((el) => el.removeClass("is-sorted"));
      th.addClass("is-sorted");
      draw();
    });
  });

  // Filters redraw the rows only, so typing never loses the caret.
  search.addEventListener("input", () => {
    filters.search = search.value;
    draw();
  });
  typeSelect.addEventListener("change", () => {
    filters.type = typeSelect.value;
    draw();
  });
  segSelect.addEventListener("change", () => {
    filters.segment = segSelect.value;
    draw();
  });
  statusSelect.addEventListener("change", () => {
    filters.status = statusSelect.value;
    draw();
  });
  sortSelect.addEventListener("change", () => {
    filters.sort = sortSelect.value as DeviceFilters["sort"];
    draw();
  });

  draw();
  renderPanels(root, ctx);
}

/** Each patch panel's ports, with the cable and the device on each: the panel as it is on the wall. */
function renderPanels(root: HTMLElement, ctx: ViewContext): void {
  if (!ctx.net.panels.length) return;
  const section = root.createDiv({ cls: "brewin-lan-panels" });
  const head = section.createDiv({ cls: "brewin-lan-section-head" });
  head.createSpan({ cls: "brewin-lan-section-title", text: "Patch panels" });
  head.createSpan({ cls: "brewin-lan-count", text: String(ctx.net.panels.length) });
  for (const panel of [...ctx.net.panels].sort((a, b) => a.title.localeCompare(b.title))) {
    const box = section.createDiv({ cls: "brewin-lan-panel" });
    const title = box.createDiv({ cls: "brewin-lan-panel-title" });
    const link = title.createSpan({ cls: "brewin-lan-link", text: panel.title });
    link.addEventListener("click", () => ctx.open(panel.path));
    const ports = panelPorts(ctx.net, panel);
    const used = ports.filter((p) => p.runs.length).length;
    title.createSpan({ cls: "brewin-lan-muted", text: ` · ${used} of ${ports.length} ports used${panel.location ? ` · ${panel.location}` : ""}` });
    if (!ports.length) {
      box.createDiv({ cls: "brewin-lan-muted", text: "No ports recorded: set `ports:` on its note, or name it from a device's cable." });
      continue;
    }
    const grid = box.createDiv({ cls: "brewin-lan-panel-grid" });
    for (const p of ports) {
      const cell = grid.createDiv({ cls: "brewin-lan-panel-port" + (p.runs.length ? " is-used" : "") + (p.runs.length > 1 ? " is-clash" : "") });
      cell.createDiv({ cls: "brewin-lan-panel-n", text: String(p.port) });
      for (const r of p.runs) {
        const who = cell.createDiv({ cls: "brewin-lan-panel-who" });
        const name = who.createSpan({ cls: "brewin-lan-link", text: r.device.title });
        name.addEventListener("click", () => ctx.focus(r.device.path));
        if (r.cable) who.createSpan({ cls: "brewin-lan-muted brewin-lan-mono", text: ` ${r.cable}` });
      }
      cell.setAttr("aria-label", p.runs.length ? `Port ${p.port}: ${p.runs.map(runText).join("; ")}` : `Port ${p.port}: free`);
      cell.setAttr("title", cell.getAttr("aria-label") ?? "");
    }
  }
}

function select(ctx: ViewContext, filters: DeviceFilters): Device[] {
  const needle = filters.search.trim().toLowerCase();
  const rows = ctx.net.devices.filter((device) => {
    if (!ctx.settings.includeRetired && device.status === "retired" && filters.status !== "retired") return false;
    if (filters.type && device.type !== filters.type) return false;
    if (filters.status && device.status !== filters.status) return false;
    if (filters.segment) {
      const segments = ctx.net.placements.filter((p) => p.device.path === device.path).map((p) => (p.segment ? segmentKey(p.segment) : "::none"));
      if (!segments.includes(filters.segment)) return false;
    }
    if (!needle) return true;
    const haystack = [
      device.title,
      device.hostname,
      device.type,
      device.location ?? "",
      device.uplink ?? "",
      ...device.ifaces.map((i) => `${i.ip ?? ""} ${i.mac ?? ""} ${i.name}`),
      ...device.services,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });

  const ipOf = (device: Device): string | null => device.ifaces.find((i) => i.ip !== null)?.ip ?? null;
  return rows.sort((a, b) => {
    switch (filters.sort) {
      case "type":
        return a.type.localeCompare(b.type) || a.title.localeCompare(b.title);
      case "status":
        return a.status.localeCompare(b.status) || a.title.localeCompare(b.title);
      case "ip": {
        const ai = ipOf(a);
        const bi = ipOf(b);
        if (ai && bi) return compareIps(ai, bi);
        if (ai) return -1;
        if (bi) return 1;
        return a.title.localeCompare(b.title);
      }
      default:
        return a.title.localeCompare(b.title);
    }
  });
}
