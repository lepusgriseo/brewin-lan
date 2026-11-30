// Declarative settings (Obsidian 1.13 and later). Each row keeps its own control code, run in a
// `render` callback exactly as the old display() ran it, while its name and description are handed
// to Obsidian, which lists them in the settings search.

import { Setting, SettingDefinition, SettingDefinitionGroup, SettingDefinitionItem } from "obsidian";

/** A heading: the rows after it, up to the next heading, form its group. */
export class Heading {
  constructor(readonly text: string) {}
}

/** Rows and headings in the order the tab shows them. */
export type Defs = (SettingDefinition | Heading)[];

/** One settings row, found by its name and description in the settings search. */
export function settingRow(name: string, desc: string | DocumentFragment | undefined, build: (s: Setting) => unknown): SettingDefinition {
  return {
    name,
    desc,
    render: (s) => {
      s.setName(name);
      if (desc !== undefined) s.setDesc(desc);
      build(s);
    },
  };
}

/** Explanatory text between rows. Not a setting, so it stays out of the search. */
export function note(text: string | DocumentFragment): SettingDefinition {
  return { name: "", desc: text, searchable: false };
}

export function heading(text: string): Heading {
  return new Heading(text);
}

/** Rows under a heading; no heading for the opening rows of a tab. */
export function group(heading: string | undefined, items: SettingDefinition[]): SettingDefinitionGroup {
  return { type: "group", heading, items };
}

/** The tab's rows, with each heading's rows gathered into its group. */
export function grouped(defs: Defs): SettingDefinitionItem[] {
  const out: SettingDefinitionItem[] = [];
  let current: SettingDefinitionGroup | null = null;
  for (const d of defs) {
    if (d instanceof Heading) {
      current = group(d.text, []);
      out.push(current);
    } else if (current) {
      current.items!.push(d);
    } else {
      out.push(d);
    }
  }
  return out;
}
