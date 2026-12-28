import { Menu, setIcon } from "obsidian";

/** One choice in a ⋯ menu. */
export interface MoreItem {
  title: string;
  icon: string;
  run: () => void;
}

/** Show a menu at the pointer, or under the control when a key press asked for it. */
export function showMenuAt(menu: Menu, e: MouseEvent): void {
  if (e.detail > 0 && (e.clientX !== 0 || e.clientY !== 0)) {
    menu.showAtMouseEvent(e);
    return;
  }
  const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect();
  menu.showAtPosition(r ? { x: r.left, y: r.bottom } : { x: 0, y: 0 });
}

/** A button that is only an icon: quiet, with a spoken label. */
export function iconBtn(parent: HTMLElement, icon: string, label: string, onClick: (e: MouseEvent) => void, cls = "brewin-lan-topbar-btn"): HTMLButtonElement {
  const b = parent.createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label } });
  setIcon(b, icon);
  b.addEventListener("click", onClick);
  return b;
}

/** ⋯: everything that isn't done every day. The items are read when it opens. */
export function moreBtn(parent: HTMLElement, label: string, items: () => MoreItem[], cls = "brewin-lan-topbar-btn"): HTMLButtonElement {
  const b = iconBtn(parent, "more-horizontal", label, (e) => {
    const menu = new Menu();
    for (const x of items()) menu.addItem((i) => i.setTitle(x.title).setIcon(x.icon).onClick(x.run));
    showMenuAt(menu, e);
  }, cls);
  b.setAttr("aria-haspopup", "menu");
  return b;
}

/** The slim bar at the top of a view: its title, then whatever the view adds, ending in ＋. */
export function viewBar(root: HTMLElement, title: string): HTMLElement {
  const bar = root.createDiv({ cls: "brewin-lan-topbar" });
  bar.createDiv({ cls: "brewin-lan-topbar-title", text: title });
  return bar;
}

/** ＋: the screen's one filled button, always last in the bar. */
export function addBtn(bar: HTMLElement, label: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = iconBtn(bar, "plus", label, onClick, "brewin-lan-topbar-btn brewin-lan-topbar-add mod-cta");
  b.removeClass("clickable-icon");
  return b;
}
