// What may talk to what: each segment note lists the segments (and `internet`) it may start a
// connection to under `allow:`, and those it may not under `deny:`. Anything in neither list is
// undecided, shown as such rather than assumed either way. Traffic within a segment is never
// filtered by a router, so the diagonal is always allowed. Pure, no Obsidian imports.

import { Network, segmentKey, segmentLabel } from "./network";
import { Segment } from "./types";

export const INTERNET = "internet";

export type Verdict = "allow" | "deny" | "unset" | "same";

export interface RuleTarget {
  /** A segment's key, or INTERNET. */
  key: string;
  /** What's written in a note's list for it: the segment's title, or `internet`. */
  name: string;
  label: string;
  segment: Segment | null;
}

export interface RuleCell {
  from: Segment;
  to: RuleTarget;
  verdict: Verdict;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a name in a list means this target: its title, its note's name, `VLAN 20`, or `internet`. */
export function namesTarget(name: string, t: RuleTarget): boolean {
  if (t.segment === null) return same(name, INTERNET) || same(name, "wan");
  const s = t.segment;
  const base = s.path ? s.path.split("/").pop()?.replace(/\.md$/i, "") ?? "" : "";
  return same(name, s.title) || (!!base && same(name, base)) || (s.vlanId !== null && same(name.replace(/\s+/g, ""), `vlan${s.vlanId}`));
}

/** The matrix's columns: every segment, then the internet. */
export function ruleTargets(net: Network): RuleTarget[] {
  return [
    ...net.segments.map((s) => ({ key: segmentKey(s), name: s.title, label: segmentLabel(s), segment: s })),
    { key: INTERNET, name: INTERNET, label: "Internet", segment: null },
  ];
}

export function verdictOf(from: Segment, to: RuleTarget): Verdict {
  if (to.segment && segmentKey(to.segment) === segmentKey(from)) return "same";
  // A deny wins over an allow written alongside it: the safe reading of a contradiction.
  if (from.deny.some((n) => namesTarget(n, to))) return "deny";
  if (from.allow.some((n) => namesTarget(n, to))) return "allow";
  return "unset";
}

/** One row per segment, one cell per target. */
export function ruleMatrix(net: Network): RuleCell[][] {
  const targets = ruleTargets(net);
  return net.segments.map((from) => targets.map((to) => ({ from, to, verdict: verdictOf(from, to) })));
}

/** Tapping a cell: undecided → allowed → blocked → undecided. */
export function nextVerdict(v: Verdict): Verdict {
  return v === "unset" ? "allow" : v === "allow" ? "deny" : v === "deny" ? "unset" : "same";
}

/**
 * A segment's `allow:` and `deny:` lists after setting one target's verdict. Any spelling that names
 * the target is taken out first, so the lists never disagree; the rest keep their order.
 */
export function withVerdict(from: Segment, to: RuleTarget, verdict: Verdict): { allow: string[]; deny: string[] } {
  const allow = from.allow.filter((n) => !namesTarget(n, to));
  const deny = from.deny.filter((n) => !namesTarget(n, to));
  if (verdict === "allow") allow.push(to.name);
  if (verdict === "deny") deny.push(to.name);
  return { allow, deny };
}

/** Names in the lists that match no segment (a typo, or a segment since deleted). */
export function unknownTargets(net: Network): { from: Segment; name: string }[] {
  const targets = ruleTargets(net);
  const out: { from: Segment; name: string }[] = [];
  for (const from of net.segments) for (const name of [...from.allow, ...from.deny]) if (!targets.some((t) => namesTarget(name, t))) out.push({ from, name });
  return out;
}

/** The rules in words, one per line, for a firewall to be set from: "IoT → Home LAN: block". */
export function rulesText(net: Network): string {
  const lines: string[] = [];
  for (const row of ruleMatrix(net)) {
    for (const c of row) {
      if (c.verdict === "allow" || c.verdict === "deny") lines.push(`${segmentLabel(c.from)} → ${c.to.label}: ${c.verdict === "allow" ? "allow" : "block"}`);
    }
  }
  return lines.join("\n");
}

/** The matrix as a markdown table: ✓ allowed, ✕ blocked, · undecided, = same segment. */
export function rulesTable(net: Network): string {
  const targets = ruleTargets(net);
  const mark: Record<Verdict, string> = { allow: "✓", deny: "✕", unset: "·", same: "=" };
  const head = `| From \\ To | ${targets.map((t) => t.label).join(" | ")} |`;
  const rule = `|---|${targets.map(() => ":-:").join("|")}|`;
  const rows = ruleMatrix(net).map((row) => `| ${segmentLabel(row[0].from)} | ${row.map((c) => mark[c.verdict]).join(" | ")} |`);
  return [head, rule, ...rows].join("\n");
}
