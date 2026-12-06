import { App, setIcon, SuggestModal } from "obsidian";
import { Network } from "./network";
import { Hit, hitDetail, hitTitle, searchNetwork } from "./search";

export interface SearchActions {
  device: (path: string, isPanel: boolean) => void;
  segment: (path: string | null) => void;
  free: (hit: Extract<Hit, { kind: "free" }>) => void;
}

/** One box for the whole network: devices, addresses, MACs, services, segments, free addresses. */
export class SearchModal extends SuggestModal<Hit> {
  constructor(app: App, private net: Network, private act: SearchActions) {
    super(app);
    this.setPlaceholder("Name, address, MAC, service, VLAN…");
    this.emptyStateText = "Nothing on the network matches.";
    this.modalEl.addClass("brewin-lan-search-modal");
    this.setInstructions([
      { command: "↵", purpose: "show it" },
      { command: "esc", purpose: "close" },
    ]);
  }

  getSuggestions(query: string): Hit[] {
    return searchNetwork(this.net, query);
  }

  renderSuggestion(hit: Hit, el: HTMLElement): void {
    el.addClass("brewin-lan-search-hit");
    const icon = el.createDiv({ cls: "brewin-lan-search-icon" });
    setIcon(icon, hit.kind === "device" ? "server" : hit.kind === "segment" ? "network" : "circle-plus");
    const text = el.createDiv();
    text.createDiv({ cls: "brewin-lan-search-title", text: hitTitle(hit) });
    text.createDiv({ cls: "brewin-lan-search-detail", text: hit.kind === "free" ? `${hitDetail(hit)} · add a device here` : hitDetail(hit) });
  }

  onChooseSuggestion(hit: Hit): void {
    if (hit.kind === "device") this.act.device(hit.device.path, this.net.panels.includes(hit.device));
    else if (hit.kind === "segment") this.act.segment(hit.segment.path);
    else this.act.free(hit);
  }
}
