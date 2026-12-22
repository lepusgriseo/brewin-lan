// The customer and business details a report needs. Pure: the hub note's frontmatter goes in, plain
// data comes out. A customer is a network (a folder), and its hub note carries who they are, so the
// details move with the folder and need no database.

export interface Customer {
  name: string;
  siteAddress: string;
  contact: string;
  contactPhone: string;
  isp: string;
  circuitId: string;
  supportHours: string;
}

export const CUSTOMER_KEYS: { key: keyof Customer; fm: string; label: string; example: string }[] = [
  { key: "name", fm: "customer", label: "Customer", example: "Harbour Dental Ltd" },
  { key: "siteAddress", fm: "site_address", label: "Site address", example: "12 Quay Street" },
  { key: "contact", fm: "contact", label: "Contact", example: "Sam Rowe, practice manager" },
  { key: "contactPhone", fm: "contact_phone", label: "Contact phone", example: "" },
  { key: "isp", fm: "isp", label: "Internet provider", example: "Openreach FTTP" },
  { key: "circuitId", fm: "circuit_id", label: "Circuit or account ID", example: "" },
  { key: "supportHours", fm: "support_hours", label: "Support hours", example: "Mon–Fri 09:00–17:30" },
];

export function customerFrom(fm: Record<string, unknown> | null | undefined): Customer {
  const c: Customer = { name: "", siteAddress: "", contact: "", contactPhone: "", isp: "", circuitId: "", supportHours: "" };
  for (const { key, fm: name } of CUSTOMER_KEYS) {
    const v = fm?.[name];
    c[key] = typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
  }
  return c;
}

/** One line of the document-control table, kept in the hub note's `reports:` list. */
export interface ReportRecord {
  date: string;
  revision: number;
  note: string;
}

const RECORD = /^(\d{4}-\d{2}-\d{2})\s*·\s*r(\d+)\s*(?:·\s*(.*))?$/;

export function recordText(r: ReportRecord): string {
  return `${r.date} · r${r.revision}${r.note ? ` · ${r.note}` : ""}`;
}

export function reportsFrom(value: unknown): ReportRecord[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: ReportRecord[] = [];
  for (const v of list) {
    const m = RECORD.exec(String(v).trim());
    if (m) out.push({ date: m[1], revision: Number(m[2]), note: (m[3] ?? "").trim() });
  }
  return out.sort((a, b) => a.revision - b.revision);
}

/** The revision the next report will carry, and the date of the last one (to list changes since). */
export function nextRevision(records: readonly ReportRecord[]): { revision: number; since: string | null } {
  const last = records[records.length - 1];
  return { revision: last ? last.revision + 1 : 1, since: last?.date ?? null };
}

/** Frontmatter keys that look like credentials: never printed, and flagged so they get moved out. */
export const SECRET_KEY = /pass(word|phrase|wd)?\b|secret|psk|token|api[ _-]?key|private[ _-]?key|credential/i;

export function secretKeys(fm: Record<string, unknown>): string[] {
  return Object.keys(fm).filter((k) => SECRET_KEY.test(k));
}
