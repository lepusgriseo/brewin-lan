// Undo for the plugin's own edits. Each write records a note's text before and after; writes that
// follow one another within a moment (a window's Save, a bulk move, a fix) make one step, which
// undoes them together. A note edited by hand since is left alone rather than overwritten. Pure.

export interface UndoEntry {
  path: string;
  /** The text before the first write in this step; null when the step created the note. */
  before: string | null;
  /** The text after the last write. */
  after: string;
  label: string;
}

export interface UndoStep {
  entries: UndoEntry[];
  at: number;
}

/** How close together writes must be to count as one action. */
export const STEP_GAP_MS = 1500;
const MAX_STEPS = 30;

export class UndoStack {
  private steps: UndoStep[] = [];

  record(entry: UndoEntry, now: number): void {
    if (entry.before === entry.after) return;
    const top = this.steps[this.steps.length - 1];
    if (top && now - top.at < STEP_GAP_MS) {
      const same = top.entries.find((e) => e.path === entry.path);
      if (same) {
        same.after = entry.after;
        // "Box A: address: … ; status: …" — both changes named, the note once.
        const what = entry.label.replace(/^[^:]+: /, "");
        if (!same.label.endsWith(what)) same.label = `${same.label}; ${what}`;
      }
      else top.entries.push(entry);
      top.at = now;
      return;
    }
    this.steps.push({ entries: [entry], at: now });
    if (this.steps.length > MAX_STEPS) this.steps.shift();
  }

  peek(): UndoStep | null {
    return this.steps[this.steps.length - 1] ?? null;
  }

  pop(): UndoStep | null {
    return this.steps.pop() ?? null;
  }

  get size(): number {
    return this.steps.length;
  }

  clear(): void {
    this.steps = [];
  }
}

/** "address: A → B", or "address: A → B, and 3 more". */
export function stepLabel(step: UndoStep): string {
  const [first, ...rest] = step.entries;
  return rest.length ? `${first.label}, and ${rest.length} more` : first.label;
}

/** What undoing an entry does, given the note's text now (null if it's gone). */
export type UndoAction = { kind: "restore"; text: string } | { kind: "trash" } | { kind: "skip"; why: string };

export function undoAction(entry: UndoEntry, current: string | null): UndoAction {
  if (current === null) return { kind: "skip", why: "it's gone" };
  if (current !== entry.after) return { kind: "skip", why: "it was edited since" };
  return entry.before === null ? { kind: "trash" } : { kind: "restore", text: entry.before };
}
