import { App, Modal, Notice } from "obsidian";
import { DeviceType, typeLabel } from "./deviceTypes";
import { inSubnet, ipToInt } from "./ip";
import { guessType, matchScan, parseScan, proposedTitle, ScanMatch } from "./importScan";
import { LanStore } from "./lanStore";
import { Network } from "./network";

/** One proposed note, as the window shows and edits it. */
interface Proposal {
  match: Extract<ScanMatch, { kind: "new" }>;
  take: boolean;
  title: string;
  type: string;
}

/**
 * "Import from a scan": paste dnsmasq leases, dhcpd leases, nmap output or a router's client table;
 * the hosts not in the notes yet are proposed as new device notes, the known ones listed with what
 * has changed. Nothing is written until Create.
 */
export class ImportModal extends Modal {
  private proposals: Proposal[] = [];
  private known: Extract<ScanMatch, { kind: "known" }>[] = [];

  constructor(app: App, private store: LanStore, private net: Network, private types: DeviceType[], private onDone: () => void, private openNote: (path: string) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("brewin-lan-modal", "brewin-lan-import");
    contentEl.createEl("h3", { text: "Import from a scan" });
    contentEl.createDiv({
      cls: "brewin-lan-muted",
      text: "Paste DHCP leases (dnsmasq or dhcpd), nmap output (normal or -oG), or the client list from your router's page. Hosts already in your notes are matched by MAC, then by address.",
    });
    const area = contentEl.createEl("textarea", { cls: "brewin-lan-import-text", attr: { rows: "6", placeholder: "1733488800 aa:bb:cc:dd:ee:ff 192.168.0.23 printer *", "aria-label": "Scan or lease list" } });
    const read = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" }).createEl("button", { text: "Read it", cls: "mod-cta" });
    const results = contentEl.createDiv({ cls: "brewin-lan-import-results" });
    const footer = contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
    footer.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    const create = footer.createEl("button", { text: "Create notes", cls: "mod-cta" });
    create.disabled = true;

    const draw = () => {
      results.empty();
      const chosen = this.proposals.filter((p) => p.take).length;
      create.setText(chosen ? `Create ${chosen} note${chosen === 1 ? "" : "s"}` : "Create notes");
      create.disabled = chosen === 0;
      if (!this.proposals.length && !this.known.length) return;
      results.createDiv({ cls: "brewin-lan-section-title", text: `New · ${this.proposals.length}` });
      if (!this.proposals.length) results.createDiv({ cls: "brewin-lan-muted", text: "Every host is already in your notes." });
      for (const p of this.proposals) {
        const row = results.createDiv({ cls: "brewin-lan-import-row" + (p.take ? "" : " is-off") });
        const box = row.createEl("input", { type: "checkbox", attr: { "aria-label": `Create a note for ${p.title}` } });
        box.checked = p.take;
        box.addEventListener("change", () => {
          p.take = box.checked;
          draw();
        });
        const main = row.createDiv({ cls: "brewin-lan-import-main" });
        const name = main.createEl("input", { type: "text", cls: "brewin-lan-import-name", attr: { "aria-label": "Note name" } });
        name.value = p.title;
        name.addEventListener("input", () => (p.title = name.value));
        const type = main.createEl("select", { cls: "dropdown brewin-lan-import-type", attr: { "aria-label": "Device type" } });
        for (const t of this.types) type.createEl("option", { value: t.id, text: t.label });
        type.value = p.type;
        type.addEventListener("change", () => (p.type = type.value));
        const h = p.match.host;
        main.createDiv({
          cls: "brewin-lan-import-facts",
          text: [h.ip, h.mac, h.vendor, h.source === "lease" ? "DHCP lease" : null].filter(Boolean).join(" · "),
        });
      }
      if (this.known.length) {
        results.createDiv({ cls: "brewin-lan-section-title", text: `Already in your notes · ${this.known.length}` });
        for (const k of this.known) {
          const row = results.createDiv({ cls: "brewin-lan-import-known" });
          const link = row.createEl("a", { text: k.device.title, href: "#" });
          link.addEventListener("click", (e) => {
            e.preventDefault();
            this.openNote(k.device.path);
          });
          row.createSpan({ cls: "brewin-lan-muted", text: ` · ${typeLabel(k.device.type, this.types)}` });
          row.createDiv({ cls: k.changed.length ? "brewin-lan-import-changed" : "brewin-lan-muted", text: k.changed.length ? `The scan shows ${k.changed.join(", ")}.` : "Matches the note." });
        }
      }
    };

    read.addEventListener("click", () => {
      const hosts = parseScan(area.value);
      if (!hosts.length) {
        new Notice("No addresses or MACs found in that text.");
        return;
      }
      const matches = matchScan(hosts, this.net);
      const used = new Set(this.net.devices.map((d) => d.title.toLowerCase()));
      this.proposals = matches.filter((m): m is Extract<ScanMatch, { kind: "new" }> => m.kind === "new").map((match) => {
        let title = proposedTitle(match.host);
        // Two hosts with the same name, or a name a note already has, get a number.
        for (let n = 2; used.has(title.toLowerCase()); n++) title = `${proposedTitle(match.host)} ${n}`;
        used.add(title.toLowerCase());
        return { match, take: true, title, type: guessType(match.host) || "other" };
      });
      this.known = matches.filter((m): m is Extract<ScanMatch, { kind: "known" }> => m.kind === "known");
      draw();
    });

    create.addEventListener("click", () => void this.createNotes());
    window.setTimeout(() => area.focus(), 0);
  }

  private async createNotes(): Promise<void> {
    const chosen = this.proposals.filter((p) => p.take && p.title.trim());
    for (const p of chosen) {
      const h = p.match.host;
      const ip = h.ip ? ipToInt(h.ip) : null;
      const segment = ip === null ? undefined : this.net.segments.find((s) => s.cidr && inSubnet(ip, s.cidr));
      await this.store.createDevice({
        title: p.title.trim(),
        type: p.type,
        status: "active",
        ip: h.ip ?? "",
        prefix: segment?.cidr?.prefix ?? null,
        mac: h.mac ?? "",
        vlan: null,
        assign: h.source === "lease" ? "dhcp" : "",
        uplink: null,
        uplinkPort: null,
        localPort: null,
        ports: null,
        managed: null,
        location: "",
      }, this.net.site);
    }
    new Notice(`${chosen.length} device note${chosen.length === 1 ? "" : "s"} created. Each still needs its uplink.`);
    this.onDone();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
