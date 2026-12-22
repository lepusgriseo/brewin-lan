import { App } from "obsidian";
import { LanStore } from "./lanStore";
import { BrewinLanSettings } from "./settings";
import { CrossLink, Network, segmentKey } from "./network";
import { SiteNet } from "./sites";
import { segmentColour } from "./palette";
import { Device, Issue, Segment } from "./types";

/** What every tab needs, assembled once per render by the view. */
export interface ViewContext {
  app: App;
  store: LanStore;
  settings: BrewinLanSettings;
  /** The network being looked at. */
  net: Network;
  /** Every network, the main one first; `net` is one of them. */
  sites: SiteNet[];
  /** Every link between two networks. */
  links: CrossLink[];
  issues: Issue[];
  /** Open a note in the main area. */
  open(path: string): void;
  /** Select a device and show it on the topology tab. */
  focus(path: string): void;
  /** Rebuild everything from the vault. */
  refresh(): void;
  /** Write the plugin's settings (per device). */
  saveSettings(): Promise<void>;
  colourOf(segment: Segment | null): string;
  /** Issues attached to one note, for the profile panel and the table's warning dots. */
  issuesFor(path: string): Issue[];
  /** Look at another network in this view, and optionally select one of its devices. */
  openSite(siteId: string, devicePath?: string | null): void;
  /** Open the device editor — what a gap in the Health tab, or the profile's ✎, reaches for. */
  edit(device: Device): void;
}

export function colourFor(net: Network, segment: Segment | null): string {
  if (segment === null) return segmentColour(null, 0);
  return segmentColour(segment, net.segmentIndex.get(segmentKey(segment)) ?? 0);
}
