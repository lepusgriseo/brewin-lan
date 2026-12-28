import { Platform } from "obsidian";
import { CUSTOMER_KEYS } from "./customer";
import { SECTION_LABELS, ReportSections } from "./report";
import { customerOf, exportPdf, lastReport, makeReport, saveCustomerField } from "./reportMake";
import { ViewContext } from "./viewContext";

export interface ReportState {
  /** What this revision changed, for the document-control table. Not kept between reports. */
  note: string;
}

/**
 * The customer report: who the network belongs to, which sections to print, and the button.
 * The report is an ordinary note, so it can be read, edited and exported with Obsidian's own tools.
 */
export function renderReport(root: HTMLElement, ctx: ViewContext, state: ReportState): void {
  const customer = customerOf(ctx);
  const last = lastReport(ctx);

  root.createEl("p", {
    cls: "brewin-lan-muted",
    text: last ? `Last report: r${last.revision}, ${last.date}. The next one is r${last.revision + 1}.` : "No report made for this network yet.",
  });

  const risky = ctx.net.devices.filter((d) => d.secretKeys.length > 0);
  if (risky.length) {
    root.createDiv({
      cls: "brewin-lan-skipped",
      text: `${risky.map((d) => d.title).join(", ")} ${risky.length === 1 ? "has" : "have"} a password-like property. Reports leave it out; move it to a password manager.`,
    });
  }

  const note = root.createEl("input", { type: "text", cls: "brewin-lan-wide", placeholder: "What changed this time, e.g. added the new switch", attr: { "aria-label": "What changed this time" } });
  note.value = state.note;
  note.addEventListener("input", () => (state.note = note.value));

  const actions = root.createDiv({ cls: "brewin-lan-exportactions" });
  const make = async (pdf: boolean): Promise<void> => {
    const file = await makeReport(ctx, root, sections, state.note);
    if (!file) return;
    state.note = "";
    await ctx.app.workspace.getLeaf("tab").openFile(file);
    if (pdf) {
      // Give the note a moment to render before the print dialog reads it.
      window.setTimeout(() => exportPdf(ctx), 800);
    }
    ctx.refresh();
  };
  actions.createEl("button", { text: "Make report", cls: "mod-cta" }).addEventListener("click", () => void make(false));
  if (Platform.isDesktopApp) {
    actions.createEl("button", { text: "Make it and export to PDF" }).addEventListener("click", () => void make(true));
  } else {
    actions.createSpan({ cls: "brewin-lan-muted", text: "PDF needs Obsidian on a computer." });
  }

  root.createDiv({ cls: "brewin-lan-section-title brewin-lan-gap", text: "Who it's for" });
  const form = root.createDiv({ cls: "brewin-lan-form" });
  for (const field of CUSTOMER_KEYS) {
    const row = form.createEl("label", { cls: "brewin-lan-form-row" });
    row.createSpan({ text: field.label });
    const input = row.createEl("input", { type: "text", placeholder: field.example });
    input.value = customer[field.key];
    // On leaving the field, not on every key: each save is a write to the network's note.
    input.addEventListener("change", () => void saveCustomerField(ctx, field.key, input.value));
  }

  const all = Object.keys(SECTION_LABELS).length;
  const on = (): string => `Sections · ${Object.values(ctx.settings.reportSections).filter(Boolean).length} of ${all}`;
  const foldout = root.createEl("details", { cls: "brewin-lan-trace" });
  const summary = foldout.createEl("summary", { text: on() });
  const picks = foldout.createDiv({ cls: "brewin-lan-sections" });
  const sections = ctx.settings.reportSections;
  for (const key of Object.keys(SECTION_LABELS) as (keyof ReportSections)[]) {
    const label = picks.createEl("label", { cls: "brewin-lan-check" });
    const box = label.createEl("input", { type: "checkbox" });
    box.checked = sections[key];
    label.createSpan({ text: SECTION_LABELS[key] });
    box.addEventListener("change", () => {
      sections[key] = box.checked;
      summary.setText(on());
      void ctx.saveSettings();
    });
  }
}
