import { test } from "node:test";
import assert from "node:assert/strict";
import { stepLabel, undoAction, UndoStack } from "../src/undo";

test("writes close together are one step; the first before and last after are kept", () => {
  const s = new UndoStack();
  s.record({ path: "a.md", before: "A0", after: "A1", label: "a: address: 1 → 2" }, 1000);
  s.record({ path: "a.md", before: "A1", after: "A2", label: "a: VLAN: none → 20" }, 1500);
  s.record({ path: "b.md", before: "B0", after: "B1", label: "status" }, 2000);
  s.record({ path: "c.md", before: "C0", after: "C0", label: "nothing" }, 2100);
  s.record({ path: "a.md", before: "A2", after: "A3", label: "later" }, 9000);
  assert.equal(s.size, 2);
  const later = s.pop()!;
  assert.equal(stepLabel(later), "later");
  const first = s.pop()!;
  assert.deepEqual(first.entries.map((e) => [e.path, e.before, e.after]), [["a.md", "A0", "A2"], ["b.md", "B0", "B1"]]);
  assert.equal(stepLabel(first), "a: address: 1 → 2; VLAN: none → 20, and 1 more");
  assert.equal(s.pop(), null);
});

test("undo restores, trashes what it created, and leaves hand edits alone", () => {
  assert.deepEqual(undoAction({ path: "a", before: "x", after: "y", label: "" }, "y"), { kind: "restore", text: "x" });
  assert.deepEqual(undoAction({ path: "a", before: null, after: "y", label: "" }, "y"), { kind: "trash" });
  assert.equal(undoAction({ path: "a", before: "x", after: "y", label: "" }, "z").kind, "skip");
  assert.equal(undoAction({ path: "a", before: "x", after: "y", label: "" }, null).kind, "skip");
});
