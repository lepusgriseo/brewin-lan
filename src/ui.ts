// Small pieces every LAN screen draws: a button with an icon, and a window's row of buttons.

import { Modal, setIcon } from "obsidian";

/** A quiet button: an icon, then what it does. */
export function chip(parent: HTMLElement, icon: string, text: string, run: () => void, cls = ""): HTMLButtonElement {
  const b = parent.createEl("button", { cls: "brewin-lan-chip" + (cls ? ` ${cls}` : "") });
  if (icon) setIcon(b.createSpan({ cls: "brewin-lan-chip-icon" }), icon);
  b.createSpan({ text });
  b.addEventListener("click", run);
  return b;
}

/** Marks a window as one of ours, so the family look and this plugin's colour reach it. */
export function dressWindow(modal: Modal): void {
  modal.modalEl.addClass("brewin-lan-window");
  modal.contentEl.addClass("brewin-lan-modal");
}

/** The buttons at a window's foot: Cancel (or another choice), then the one that does the job. */
export function windowFoot(modal: Modal, text: string, run: () => void, other: { text: string; run: () => void } | null = { text: "Cancel", run: () => modal.close() }): HTMLElement {
  const foot = modal.contentEl.createDiv({ cls: "brewin-lan-modal-buttons" });
  if (other) foot.createEl("button", { text: other.text }).addEventListener("click", other.run);
  foot.createEl("button", { cls: "mod-cta", text }).addEventListener("click", run);
  return foot;
}
