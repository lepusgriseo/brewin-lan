import { stepLabel, undoAction, UndoStack } from "./undo";
import { describeRouting, Routing, routingToFrontmatter } from "./routing";
import { describeEntry, FhrpEntry, fhrpToFrontmatter } from "./fhrp";
import { addressOf, changeLine, changeText, runOf, uplinkOf, uplinkText } from "./changelog";
import { App, CachedMetadata, normalizePath, TFile, TFolder } from "obsidian";
import { BrewinLanSettings } from "./settings";
import { deviceFromNote, hasTag, hostnameFrom, linkPath, linkText, NoteInput, pick } from "./parse";
import { buildNetwork, CrossLink, Network, Site } from "./network";
import { crossIssues, findSites, inSiteFolder, linkSites, networksRoot, siteOf, SiteNet } from "./sites";
import { segmentFromNote } from "./parse";
import { applyPortConfig, applyPortHardware, portChannelsToFrontmatter, portConfigToFrontmatter, portGroupsToFrontmatter, PortHardware, PortSetup } from "./ports";
import { applyMembership, Membership, Stp } from "./switching";
import { Device, DeviceStatus, Issue, Segment } from "./types";

/** What the "new device" dialog collects. Everything but the name is optional. */
export interface NewDeviceFields {
  title: string;
  type: string;
  status: DeviceStatus;
  ip: string;
  prefix: number | null;
  mac: string;
  vlan: number | null;
  assign: string;
  uplink: string | null;
  /** Port at the uplink's end. */
  uplinkPort: number | null;
  /** Port at this device's own end. */
  localPort: number | null;
  ports: number | null;
  /** Managed / unmanaged / not recorded — only meaningful for the switch-shaped types. */
  managed: boolean | null;
  location: string;
  make?: string;
  model?: string;
  serial?: string;
  firmware?: string;
  warranty?: string;
}

/** The inventory fields a device note can carry. */
export type Hardware = { make: string; model: string; serial: string; firmware: string; warranty: string };

export interface NewSegmentFields {
  title: string;
  vlanId: number | null;
  cidr: string;
  gateway: string;
  pool: string;
  purpose: string;
}

/**
 * The one place that touches the vault.
 *
 * Reads come from Obsidian's metadata cache, never from disk. The network is kept until a device
 * or segment note changes — the plugin calls `invalidate` for exactly those edits — because
 * rebuilding it meant reading every note in the vault twice, on every redraw and after any edit
 * anywhere. Writes go through `processFrontMatter`, so the body of a note is never rewritten.
 */
export class LanStore {
  private cached: { sites: SiteNet[]; links: CrossLink[]; cross: Map<string, Issue[]> } | null = null;

  constructor(private app: App, private settings: BrewinLanSettings) {}

  invalidate(): void {
    this.cached = null;
  }

  /** Whether `path` was a device or segment when last read — so a note that stops being one still refreshes. */
  knows(path: string): boolean {
    return !!this.cached?.sites.some(({ net }) => net.byPath.has(path) || net.segments.some((s) => s.path === path));
  }

  /** The folder the networks live in ("" when the devices folder is at the top of the vault). */
  root(): string {
    return networksRoot(this.settings);
  }

  /** Every folder under the networks folder — where another network would be. Only our own folders are walked. */
  private folders(): string[] {
    const root = this.root();
    const top = root ? this.app.vault.getAbstractFileByPath(root) : null;
    if (!(top instanceof TFolder)) return [];
    const out: string[] = [];
    const walk = (f: TFolder): void => {
      for (const c of f.children) {
        if (!(c instanceof TFolder)) continue;
        out.push(c.path);
        walk(c);
      }
    };
    walk(top);
    return out;
  }

  private tagsOf(fm: Record<string, unknown>, cache: CachedMetadata | null): string[] {
    const tags = new Set<string>();
    const raw = fm.tags ?? fm.tag;
    if (Array.isArray(raw)) raw.forEach((t) => tags.add(String(t)));
    else if (typeof raw === "string") raw.split(/[,\s]+/).forEach((t) => t && tags.add(t));
    cache?.tags?.forEach((t) => tags.add(t.tag));
    return [...tags];
  }

  private notes(): { file: TFile; input: NoteInput; tags: string[] }[] {
    const out: { file: TFile; input: NoteInput; tags: string[] }[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = (cache?.frontmatter ?? {}) as Record<string, unknown>;
      out.push({
        file,
        input: { path: file.path, basename: file.basename, frontmatter: fm, mtime: file.stat.mtime },
        tags: this.tagsOf(fm, cache),
      });
    }
    return out;
  }

  private readDevices(notes: { input: NoteInput; tags: string[] }[], sites: Site[]): Device[] {
    const devices: Device[] = [];
    for (const { input, tags } of notes) {
      const tagged = hasTag(tags, this.settings.deviceTag);
      // A note sitting in the devices folder counts even untagged — but only if it looks like a
      // device, so the folder's own hub note doesn't turn into a mystery box on the diagram.
      const looksLikeOne = pick(input.frontmatter, "ip", "ipv4", "mac", "device", "interfaces") !== undefined;
      if (!tagged && !(inSiteFolder(input.path, sites, "devicesFolder") && looksLikeOne)) continue;
      devices.push(deviceFromNote(input, this.settings.deviceTypes));
    }
    return devices.sort((a, b) => a.title.localeCompare(b.title));
  }

  private readSegments(notes: { input: NoteInput; tags: string[] }[], sites: Site[]): Segment[] {
    const segments: Segment[] = [];
    for (const { input, tags } of notes) {
      const tagged = hasTag(tags, this.settings.segmentTag);
      const looksLikeOne = pick(input.frontmatter, "cidr", "subnet", "network") !== undefined;
      if (!tagged && !(inSiteFolder(input.path, sites, "segmentsFolder") && looksLikeOne)) continue;
      segments.push(segmentFromNote(input));
    }
    // VLANs in numeric order, untagged subnets after them — the order the bands and tabs read in.
    return segments.sort((a, b) => {
      if (a.vlanId !== null && b.vlanId !== null) return a.vlanId - b.vlanId;
      if (a.vlanId !== null) return -1;
      if (b.vlanId !== null) return 1;
      return a.title.localeCompare(b.title);
    });
  }

  /** Every network, read in one pass over the vault and kept until `invalidate`. The main one is first. */
  private all(): { sites: SiteNet[]; links: CrossLink[]; cross: Map<string, Issue[]> } {
    if (!this.cached) {
      const sites = findSites(this.settings, this.folders());
      const notes = this.notes();
      const devices = this.readDevices(notes, sites);
      const segments = this.readSegments(notes, sites);
      const list: SiteNet[] = sites.map((site) => ({
        site,
        net: buildNetwork(
          devices.filter((d) => siteOf(d.path, sites) === site),
          segments.filter((s) => s.path !== null && siteOf(s.path, sites) === site),
          site
        ),
      }));
      const links = linkSites(list);
      this.cached = { sites: list, links, cross: crossIssues(list, links) };
    }
    return this.cached;
  }

  sites(): SiteNet[] {
    return this.all().sites;
  }

  /** Every link between two networks. */
  links(): CrossLink[] {
    return this.all().links;
  }

  /** The issues only visible across networks, for one network. */
  crossIssuesFor(siteId: string): Issue[] {
    return this.all().cross.get(siteId) ?? [];
  }

  /** One network by id; the main one when the id is unknown (a deleted folder) or not given. */
  network(siteId?: string | null): Network {
    const sites = this.sites();
    return (siteId ? sites.find((s) => s.site.id === siteId) : undefined)?.net ?? sites[0].net;
  }

  /** A new network: its folder, devices and segments folders, and a hub note to link up to. */
  async createSite(name: string): Promise<Site> {
    const root = this.root();
    const folder = normalizePath(root ? `${root}/${name}` : name);
    const devicesName = this.settings.devicesFolder.replace(/\/+$/, "").split("/").pop() || "Devices";
    const segmentsName = this.settings.segmentsFolder.replace(/\/+$/, "").split("/").pop() || "Segments";
    await this.ensureFolder(`${folder}/${devicesName}`);
    await this.ensureFolder(`${folder}/${segmentsName}`);
    const hub = normalizePath(`${folder}/${name}.md`);
    if (!this.app.vault.getAbstractFileByPath(hub)) {
      const lines = ["---", `up: "[[${this.settings.hubNote}]]"`, `created: ${this.today()}`, `modified: ${this.today()}`, "---", "", `# ${name}`, "", `A network in Brewin LAN: devices in ${devicesName}/, VLANs and subnets in ${segmentsName}/.`, "", "## Notes", ""];
      await this.created(hub, lines.join("\n"), `network ${name}`);
    }
    this.invalidate();
    return this.sites().find((s) => s.site.folder === folder)?.site ?? this.sites()[0].site;
  }

  fileFor(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : null;
  }

  private async ensureFolder(path: string): Promise<void> {
    const parts = normalizePath(path).split("/");
    let sofar = "";
    for (const part of parts) {
      sofar = sofar ? `${sofar}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(sofar);
      if (existing instanceof TFolder) continue;
      if (existing) return; // a file of that name is in the way; let the create fail loudly
      try {
        await this.app.vault.createFolder(sofar);
      } catch {
        /* created concurrently — fine */
      }
    }
  }

  private uniquePath(folder: string, title: string): string {
    const safe = title.replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || "Device";
    let path = normalizePath(`${folder}/${safe}.md`);
    let n = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder}/${safe} ${n++}.md`);
    return path;
  }

  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /** Where a new note goes: the network's own folders and hub, or the main network's. */
  private target(site?: Site): Site {
    return site && site.devicesFolder ? site : this.sites()[0].site;
  }

  async createDevice(fields: NewDeviceFields, site?: Site): Promise<TFile> {
    const at = this.target(site);
    await this.ensureFolder(at.devicesFolder);
    const path = this.uniquePath(at.devicesFolder, fields.title);
    const lines = ["---", `up: "[[${at.hub}]]"`, "tags:", `  - ${this.settings.deviceTag}`, `device: ${fields.type}`, `status: ${fields.status}`];
    lines.push(`hostname: ${hostnameFrom(fields.title)}`);
    if (fields.ip) lines.push(`ip: ${fields.ip}${fields.prefix !== null ? "/" + fields.prefix : ""}`);
    if (fields.mac) lines.push(`mac: ${fields.mac}`);
    if (fields.vlan !== null) lines.push(`vlan: ${fields.vlan}`);
    if (fields.assign) lines.push(`assign: ${fields.assign}`);
    if (fields.uplink) lines.push(`uplink: "${uplinkLink(fields.uplink)}"`);
    if (fields.uplinkPort !== null) lines.push(`uplink_port: ${fields.uplinkPort}`);
    if (fields.localPort !== null) lines.push(`local_port: ${fields.localPort}`);
    if (fields.ports !== null) lines.push(`ports: ${fields.ports}`);
    if (fields.managed !== null) lines.push(`managed: ${fields.managed}`);
    if (fields.location) lines.push(`location: ${fields.location}`);
    for (const key of ["make", "model", "serial", "firmware", "warranty"] as const) {
      const v = fields[key]?.trim();
      if (v) lines.push(`${key}: ${v}`);
    }
    lines.push(`created: ${this.today()}`, `modified: ${this.today()}`, "---", "", `# ${fields.title}`, "", "## Notes", "");
    return this.created(path, lines.join("\n"), fields.title);
  }

  async createSegment(fields: NewSegmentFields, site?: Site): Promise<TFile> {
    const at = this.target(site);
    await this.ensureFolder(at.segmentsFolder);
    const path = this.uniquePath(at.segmentsFolder, fields.title);
    const lines = ["---", `up: "[[${at.hub}]]"`, "tags:", `  - ${this.settings.segmentTag}`];
    if (fields.vlanId !== null) lines.push(`vlan: ${fields.vlanId}`);
    lines.push(`name: ${fields.title}`);
    if (fields.cidr) lines.push(`cidr: ${fields.cidr}`);
    if (fields.gateway) lines.push(`gateway: ${fields.gateway}`);
    if (fields.pool) lines.push(`dhcp_range: ${fields.pool}`);
    if (fields.purpose) lines.push(`purpose: ${fields.purpose}`);
    lines.push(`created: ${this.today()}`, `modified: ${this.today()}`, "---", "", `# ${fields.title}`, "", "## Notes", "");
    return this.created(path, lines.join("\n"), fields.title);
  }

  // ── Undo ───────────────────────────────────────────────────────────────────

  /** The plugin's own edits, newest last, for the view's undo button. */
  readonly undo = new UndoStack();

  private async created(path: string, text: string, title: string): Promise<TFile> {
    const file = await this.app.vault.create(path, text);
    this.undo.record({ path, before: null, after: await this.app.vault.read(file), label: `created ${title}` }, Date.now());
    return file;
  }

  /** Runs a write against one note and records its text before and after. */
  private async tracked(file: TFile, label: string, write: () => Promise<void>): Promise<void> {
    const before = await this.app.vault.read(file);
    await write();
    this.undo.record({ path: file.path, before, after: await this.app.vault.read(file), label }, Date.now());
  }

  /** Undoes the last step. Says what it did, or why it couldn't. */
  async undoLast(): Promise<string> {
    const step = this.undo.pop();
    if (!step) return "Nothing to undo.";
    const label = stepLabel(step);
    const skipped: string[] = [];
    // Newest first, so a note written twice in a step ends at its first `before`.
    for (const entry of [...step.entries].reverse()) {
      const file = this.fileFor(entry.path);
      const action = undoAction(entry, file ? await this.app.vault.read(file) : null);
      if (action.kind === "skip" || !file) skipped.push(`${entry.path.split("/").pop()?.replace(/\.md$/, "")} (${action.kind === "skip" ? action.why : "gone"})`);
      else if (action.kind === "trash") await this.app.fileManager.trashFile(file);
      else await this.app.vault.modify(file, action.text);
    }
    this.invalidate();
    if (skipped.length === step.entries.length) return `Couldn't undo ${label}: ${skipped.join(", ")}.`;
    return skipped.length ? `Undid ${label}, except ${skipped.join(", ")}.` : `Undid ${label}.`;
  }

  /** Every write goes through here, so `modified:` is always kept honest. */
  /** `change`, when given and not null, is appended to the note's change log. */
  private async edit(path: string, mutate: (fm: Record<string, unknown>) => void, change: string | null = null): Promise<void> {
    const file = this.fileFor(path);
    if (!file) return;
    await this.tracked(file, `${file.basename}: ${change ?? "edited"}`, () => this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      mutate(fm);
      if (change && this.settings.changeLogOn) {
        const key = this.keyFor(fm, "changes", ["changes", "change log", "change_log", "changelog", "history"]);
        const list = Array.isArray(fm[key]) ? [...(fm[key] as unknown[])] : fm[key] ? [fm[key]] : [];
        list.push(changeLine(this.today(), change));
        fm[key] = list;
      }
      (fm).modified = this.today();
    }));
  }

  /**
   * Sets the primary address.
   *
   * Only the flat `ip:` field is touched: a device with an `interfaces:` list has its extra
   * addresses written by hand and the plugin has no business guessing which one was meant.
   */
  async setAddress(device: Device, cidrText: string): Promise<void> {
    await this.edit(device.path, (fm) => {
      const key = "IP" in fm ? "IP" : "ip";
      if (Array.isArray(fm[key])) {
        const list = [...(fm[key] as unknown[])];
        list[0] = cidrText;
        fm[key] = list;
      } else {
        fm[key] = cidrText;
      }
    }, changeText("address", addressOf(device), cidrText));
  }

  async setVlan(device: Device, vlan: number | null): Promise<void> {
    await this.edit(device.path, (fm) => {
      if (vlan === null) delete fm.vlan;
      else fm.vlan = vlan;
    }, changeText("VLAN", device.ifaces[0]?.vlan?.toString() ?? null, vlan?.toString() ?? null));
  }

  /** Both ends of the link at once: `uplink_port` is theirs, `local_port` is ours. */
  async setUplink(device: Device, uplinkTitle: string | null, port: number | null, localPort: number | null = null): Promise<void> {
    await this.edit(device.path, (fm) => {
      if (uplinkTitle === null) {
        delete fm.uplink;
        delete fm.uplink_port;
        delete fm.local_port;
        return;
      }
      // A link that already names this device stays as it was written (alias, path and all).
      if ((linkPath(fm.uplink) ?? linkText(fm.uplink)) !== uplinkTitle) fm.uplink = uplinkLink(uplinkTitle);
      if (port === null) delete fm.uplink_port;
      else fm.uplink_port = port;
      if (localPort === null) delete fm.local_port;
      else fm.local_port = localPort;
    }, changeText("uplink", uplinkOf(device), uplinkText(uplinkTitle, port, localPort)));
  }

  /** The cable of a device's uplink: its label, and the patch panel and port it runs through. */
  async setRun(device: Device, run: { cable: string; patch: string | null; patchPort: number | null }): Promise<void> {
    await this.edit(device.path, (fm) => {
      const cableKey = this.keyFor(fm, "cable", ["cable", "cable label", "cable_label", "cable id", "cable_id"]);
      const patchKey = this.keyFor(fm, "patch", ["patch", "patch panel", "patch_panel", "via"]);
      const portKey = this.keyFor(fm, "patch_port", ["patch_port", "patch port", "panel port", "panel_port"]);
      if (run.cable.trim()) fm[cableKey] = run.cable.trim();
      else delete fm[cableKey];
      if (run.patch) fm[patchKey] = `[[${run.patch}]]`;
      else delete fm[patchKey];
      if (run.patch && run.patchPort !== null) fm[portKey] = run.patchPort;
      else delete fm[portKey];
    }, changeText("cable", runOf(device), runOf({ ...device, cable: run.cable.trim() || null, patch: run.patch, patchPort: run.patch ? run.patchPort : null })));
  }

  async setStatus(device: Device, status: DeviceStatus): Promise<void> {
    await this.edit(device.path, (fm) => {
      fm.status = status;
    }, changeText("status", device.status, status));
  }

  async setManaged(device: Device, managed: boolean | null): Promise<void> {
    await this.edit(device.path, (fm) => {
      if (managed === null) delete fm.managed;
      else fm.managed = managed;
    });
  }

  async setLocation(device: Device, location: string): Promise<void> {
    await this.edit(device.path, (fm) => {
      const key = this.keyFor(fm, "location", ["location", "room", "site"]);
      if (location) fm[key] = location;
      else delete fm[key];
    });
  }

  /** Make, model, serial, firmware and warranty end; an empty one is taken off the note. */
  async setHardware(device: Device, hw: Hardware): Promise<void> {
    const aliases: Record<keyof Hardware, string[]> = {
      make: ["make", "manufacturer", "brand", "vendor"],
      model: ["model", "model number", "model no"],
      serial: ["serial", "serial number", "serial no", "s/n"],
      firmware: ["firmware", "firmware version", "os version"],
      warranty: ["warranty", "warranty end", "warranty until", "warranty expires"],
    };
    const same = (Object.keys(aliases) as (keyof Hardware)[]).every((k) => (hw[k].trim() || null) === device[k]);
    if (same) return;
    await this.edit(device.path, (fm) => {
      for (const k of Object.keys(aliases) as (keyof Hardware)[]) {
        const key = this.keyFor(fm, k, aliases[k]);
        const v = hw[k].trim();
        if (v) fm[key] = v;
        else delete fm[key];
      }
    }, "hardware details edited");
  }

  async setType(device: Device, type: string): Promise<void> {
    await this.edit(device.path, (fm) => {
      fm.device = type;
    }, changeText("type", device.type, type));
  }

  async setMac(device: Device, mac: string): Promise<void> {
    await this.edit(device.path, (fm) => {
      const key = "MAC" in fm ? "MAC" : "mac";
      if (mac) fm[key] = mac;
      else delete fm[key];
    }, changeText("MAC", device.ifaces[0]?.mac ?? null, mac || null));
  }

  async setAssignment(device: Device, assign: string): Promise<void> {
    await this.edit(device.path, (fm) => {
      if (assign) fm.assign = assign;
      else delete fm.assign;
    }, changeText("assignment", device.ifaces[0]?.assign === "unknown" ? null : device.ifaces[0]?.assign, assign || null));
  }

  /** Writes back under whichever spelling the note already uses, so a hand-written key survives. */
  private keyFor(fm: Record<string, unknown>, canonical: string, aliases: string[]): string {
    return aliases.find((a) => a in fm) ?? canonical;
  }

  /**
   * The hardware of some ports: medium, connector, capable speeds, PoE.
   *
   * Rewritten as whole blocks rather than edited in place, because "ports 9–11 are 2.5G" has to
   * behave the same however many groups those ports were previously spread across. The canonical
   * form that comes back is still what a person would have typed.
   */
  async setPortHardware(device: Device, ports: number[], hardware: PortHardware): Promise<void> {
    const groups = applyPortHardware(device.portGroups, ports, hardware);
    await this.edit(device.path, (fm) => {
      const key = this.keyFor(fm, "port_groups", ["port_groups", "portGroups", "port groups", "port types"]);
      const out = portGroupsToFrontmatter(groups);
      if (out.length) fm[key] = out;
      else delete fm[key];
    });
  }

  /** The configuration of some ports: access or trunk, which VLAN, a label. */
  async setPortSetup(device: Device, ports: number[], setup: PortSetup): Promise<void> {
    const configs = applyPortConfig(device.portConfig, ports, setup);
    await this.edit(device.path, (fm) => {
      const key = this.keyFor(fm, "port_config", ["port_config", "portConfig", "port config", "port map"]);
      const out = portConfigToFrontmatter(configs);
      if (out.length) fm[key] = out;
      else delete fm[key];
    });
  }

  /** Puts ports into a port channel (or takes them out of every one). */
  async setChannelMembership(device: Device, ports: number[], membership: Membership): Promise<void> {
    const channels = applyMembership(device.portChannels, ports, membership);
    await this.edit(device.path, (fm) => {
      const key = this.keyFor(fm, "port_channels", ["port_channels", "portChannels", "port channels", "lags", "etherchannels", "bonds"]);
      const out = portChannelsToFrontmatter(channels);
      if (out.length) fm[key] = out;
      else delete fm[key];
    });
  }

  /** Static routes and routing protocols. A protocol set to null is removed from the note. */
  async setRouting(device: Device, routing: Routing): Promise<void> {
    const out = routingToFrontmatter(routing);
    await this.edit(device.path, (fm) => {
      const put = (key: string, value: unknown) => {
        if (value === null) delete fm[key];
        else fm[key] = value;
      };
      put(this.keyFor(fm, "routes", ["routes", "static_routes", "static routes", "ip_routes", "ip routes"]), out.routes);
      put(this.keyFor(fm, "ospf", ["ospf", "OSPF"]), out.ospf);
      put(this.keyFor(fm, "eigrp", ["eigrp", "EIGRP"]), out.eigrp);
      put(this.keyFor(fm, "bgp", ["bgp", "BGP"]), out.bgp);
    }, `routing ${describeRouting(routing) || "cleared"}`);
  }

  /** HSRP/VRRP/GLBP groups this device is in. */
  async setFhrp(device: Device, entries: FhrpEntry[]): Promise<void> {
    await this.edit(device.path, (fm) => {
      const key = this.keyFor(fm, "fhrp", ["fhrp", "first_hop_redundancy", "gateway_redundancy", "hsrp", "vrrp", "glbp", "standby"]);
      const out = fhrpToFrontmatter(entries);
      if (out.length) fm[key] = out;
      else delete fm[key];
    }, entries.length ? `gateway redundancy ${entries.map(describeEntry).join(", ")}` : "gateway redundancy cleared");
  }

  /** Spanning tree: the mode and bridge priority. Null clears. */
  async setStp(device: Device, stp: Stp): Promise<void> {
    await this.edit(device.path, (fm) => {
      const modeKey = this.keyFor(fm, "stp_mode", ["stp_mode", "stp mode", "spanning_tree", "spanning tree", "stp"]);
      const prioKey = this.keyFor(fm, "stp_priority", ["stp_priority", "stp priority", "bridge_priority", "bridge priority"]);
      if (stp.mode) fm[modeKey] = stp.mode;
      else delete fm[modeKey];
      if (stp.priority !== null) fm[prioKey] = stp.priority;
      else delete fm[prioKey];
    }, stp.priority !== null || stp.mode ? `spanning tree ${[stp.mode, stp.priority !== null ? `priority ${stp.priority}` : null].filter(Boolean).join(", ")}` : null);
  }

  /** Datasheet figures. Null clears, so a wrong number can be removed rather than zeroed. */
  async setPower(device: Device, fields: { watts?: number | null; wattsMax?: number | null; poeClass?: number | null; poeBudget?: number | null; poeMaxPerPort?: number | null; poeStandard?: string | null }): Promise<void> {
    const put = (fm: Record<string, unknown>, key: string, value: number | string | null | undefined) => {
      if (value === undefined) return;
      if (value === null || value === "") delete fm[key];
      else fm[key] = value;
    };
    await this.edit(device.path, (fm) => {
      put(fm, "watts", fields.watts);
      put(fm, "watts_max", fields.wattsMax);
      put(fm, "poe_class", fields.poeClass);
      put(fm, "poe_budget", fields.poeBudget);
      put(fm, "poe_max_per_port", fields.poeMaxPerPort);
      put(fm, "poe_standard", fields.poeStandard);
    });
  }

  /**
   * Records a meter reading.
   *
   * The frontmatter figure is what the maths uses; the dated line in the body is the history, and
   * is **appended** so that everything already written in the note survives. A reading on a device
   * that takes PoE is written to `poe_watts:` instead, because that is the figure its switch's
   * budget is charged.
   */
  async logPowerReading(device: Device, watts: number, note: string): Promise<void> {
    const poePowered = device.power.poePowered || device.power.poeClass !== null || device.power.poeWatts !== null;
    await this.edit(device.path, (fm) => {
      if (poePowered) fm.poe_watts = watts;
      else fm.watts_measured = watts;
      fm.measured_on = this.today();
    });

    const file = this.fileFor(device.path);
    if (!file) return;
    const entry = `- ${this.today()} — ${watts} W${note.trim() ? ` · ${note.trim()}` : ""}`;
    await this.tracked(file, `${file.basename}: power reading`, async () => {
      await this.app.vault.process(file, (text) => {
        const heading = /^##\s+Power log\s*$/m.exec(text);
        if (!heading) return `${text.replace(/\s*$/, "")}\n\n## Power log\n\n${entry}\n`;
        const at = heading.index + heading[0].length;
        return `${text.slice(0, at)}\n${entry}${text.slice(at)}`;
      });
    });
  }

  /** A segment's firewall rules: what it may and may not reach. Empty lists are removed. */
  async setRules(segment: Segment, rules: { allow: string[]; deny: string[] }): Promise<void> {
    if (!segment.path) return;
    await this.edit(segment.path, (fm) => {
      const allowKey = this.keyFor(fm, "allow", ["allow", "may reach", "may_reach", "reaches"]);
      const denyKey = this.keyFor(fm, "deny", ["deny", "block", "blocked"]);
      if (rules.allow.length) fm[allowKey] = rules.allow;
      else delete fm[allowKey];
      if (rules.deny.length) fm[denyKey] = rules.deny;
      else delete fm[denyKey];
    });
  }

  /** Adds the device tag to a note that is already about a device — the migration path for the
   *  notes that existed before this plugin did. */
  async adoptNote(path: string): Promise<void> {
    await this.edit(path, (fm) => {
      const tag = this.settings.deviceTag;
      const raw = fm.tags;
      if (Array.isArray(raw)) {
        if (!raw.map(String).some((t) => t.replace(/^#/, "") === tag)) fm.tags = [...(raw as unknown[]), tag];
      } else if (typeof raw === "string" && raw) {
        fm.tags = [raw, tag];
      } else {
        fm.tags = [tag];
      }
    });
  }
}

/** A link to an uplink: `[[Router]]`, or with a path (another network) `[[Lab/Devices/Router|Router]]`, which reads as the name. */
export function uplinkLink(target: string): string {
  if (!target.includes("/")) return `[[${target}]]`;
  return `[[${target}|${target.split("/").pop() ?? target}]]`;
}
