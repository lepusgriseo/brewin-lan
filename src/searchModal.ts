import { App, setIcon, SuggestModal } from "obsidian";
import { Hit, hitDetail, hitTitle, searchSites, SiteHit } from "./search";
import { SiteNet } from "./sites";

export interface SearchActions {
  device: (path: string, isPanel: boolean) => void;
  segment: (path: string | null) => void;
  free: (hit: Extract<Hit, { kind: "free" }>) => void;
  /** Switch the view to another network, before acting on a hit that's there. */
  site: (siteId: string) => void;
}

/** One box for every network: devices, addresses, MACs, services, segments, free addresses. */
export class SearchModal extends SuggestModal<SiteHit> {
  constructor(app: App, private sites: SiteNet[], private currentId: string, private act: SearchActions) {
    super(app);
    this.setPlaceholder("Name, address, MAC, service, VLAN…");
    this.emptyStateText = "Nothing on the network matches.";
    this.modalEl.addClass("brewin-lan-search-modal");
    this.setInstructions([
      { command: "↵", purpose: "show it" },
      { command: "esc", purpose: "close" },
    ]);
  }

  getSuggestions(query: string): SiteHit[] {
    return searchSites(this.sites, this.currentId, query);
  }

  renderSuggestion(found: SiteHit, el: HTMLElement): void {
    const hit = found.hit;
    el.addClass("brewin-lan-search-hit");
    const icon = el.createDiv({ cls: "brewin-lan-search-icon" });
    setIcon(icon, hit.kind === "device" ? "server" : hit.kind === "segment" ? "network" : "circle-plus");
    const text = el.createDiv();
    text.createDiv({ cls: "brewin-lan-search-title", text: hitTitle(hit) });
    const detail = hit.kind === "free" ? `${hitDetail(hit)} · add a device here` : hitDetail(hit);
    text.createDiv({ cls: "brewin-lan-search-detail", text: this.sites.length > 1 && !found.here ? `${found.siteName} · ${detail}` : detail });
  }

  onChooseSuggestion(found: SiteHit): void {
    const hit = found.hit;
    if (!found.here) this.act.site(found.siteId);
    const net = this.sites.find((s) => s.site.id === found.siteId)?.net;
    if (hit.kind === "device") this.act.device(hit.device.path, !!net?.panels.includes(hit.device));
    else if (hit.kind === "segment") this.act.segment(hit.segment.path);
    else this.act.free(hit);
  }
}
