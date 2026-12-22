// Writing a report: the part that touches the vault. Everything it prints comes from report.ts.

import { Notice, TFile } from "obsidian";
import { Customer, CUSTOMER_KEYS, customerFrom, nextRevision, recordText, reportsFrom } from "./customer";
import { poeSupplies } from "./power";
import { buildReport, ReportSections } from "./report";
import { buildTopology } from "./topology";
import { exportFolder, saveDiagram } from "./topoExport";
import { ViewContext } from "./viewContext";

export const REPORT_FILE = "Network Report";

/** The network's hub note: where the customer's details and the list of reports are kept. */
export function hubFile(ctx: ViewContext): TFile | null {
  return ctx.app.metadataCache.getFirstLinkpathDest(ctx.net.site.hub, "") ?? null;
}

function hubProperties(ctx: ViewContext): Record<string, unknown> {
  const file = hubFile(ctx);
  return (file && ctx.app.metadataCache.getFileCache(file)?.frontmatter) || {};
}

export function customerOf(ctx: ViewContext): Customer {
  return customerFrom(hubProperties(ctx));
}

export function lastReport(ctx: ViewContext): { revision: number; date: string } | null {
  const records = reportsFrom(hubProperties(ctx).reports);
  const last = records[records.length - 1];
  return last ? { revision: last.revision, date: last.date } : null;
}

/** Saves one customer detail on the hub note; an empty one is taken off. */
export async function saveCustomerField(ctx: ViewContext, key: keyof Customer, value: string): Promise<void> {
  const file = hubFile(ctx);
  if (!file) {
    new Notice(`The network's note "${ctx.net.site.hub}" wasn't found, so there is nowhere to keep this.`);
    return;
  }
  const name = CUSTOMER_KEYS.find((k) => k.key === key)?.fm;
  if (!name) return;
  await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    if (value.trim()) fm[name] = value.trim();
    else delete fm[name];
  });
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** Builds the report, saves its diagrams and the note, and records the revision. Returns the note. */
export async function makeReport(ctx: ViewContext, host: HTMLElement, sections: ReportSections, note: string): Promise<TFile | null> {
  const s = ctx.settings;
  const hub = hubFile(ctx);
  const props = hubProperties(ctx);
  const history = reportsFrom(props.reports);
  const { revision, since } = nextRevision(history);
  try {
    const topoFor = (mode: "tree" | "vlan") =>
      buildTopology(ctx.net, {
        mode, nodeSpacing: s.nodeSpacing, levelSpacing: s.levelSpacing, showInternet: s.showInternet, types: s.deviceTypes, includeRetired: s.includeRetired,
      });
    const diagram = sections.diagram ? await saveDiagram(host, ctx, topoFor("tree"), "tree", "svg", { print: true, name: "Report diagram (tree)", quiet: true }) : null;
    const vlanDiagram = sections.vlanDiagram ? await saveDiagram(host, ctx, topoFor("vlan"), "vlan", "svg", { print: true, name: "Report diagram (by VLAN)", quiet: true }) : null;

    const text = buildReport({
      net: ctx.net,
      types: s.deviceTypes,
      customer: customerFrom(props),
      business: { name: s.businessName, logo: s.businessLogo, preparedBy: s.preparedBy, footer: s.reportFooter },
      sections,
      issues: ctx.issues,
      supplies: s.powerOn ? poeSupplies(ctx.net) : [],
      domain: s.lanDomain,
      today: today(),
      revision,
      since,
      history,
      note: note.trim(),
      diagram,
      vlanDiagram,
    });

    const path = `${exportFolder(ctx)}/${REPORT_FILE}.md`;
    const existing = ctx.store.fileFor(path);
    const file = existing ?? (await ctx.app.vault.create(path, text));
    if (existing) await ctx.app.vault.modify(existing, text);

    if (hub) {
      await ctx.app.fileManager.processFrontMatter(hub, (fm: Record<string, unknown>) => {
        const list = Array.isArray(fm.reports) ? [...(fm.reports as unknown[])] : fm.reports ? [fm.reports] : [];
        list.push(recordText({ date: today(), revision, note: note.trim() }));
        fm.reports = list;
      });
    }
    new Notice(`Report r${revision} saved to ${path}`);
    return file;
  } catch (e) {
    new Notice(e instanceof Error ? e.message : "Couldn't make the report.");
    return null;
  }
}

/** Obsidian's own Export to PDF, on the open note. */
export function exportPdf(ctx: ViewContext): void {
  const commands = (ctx.app as unknown as { commands: { executeCommandById(id: string): boolean } }).commands;
  if (!commands.executeCommandById("workspace:export-pdf")) new Notice("Export to PDF isn't available here.");
}
