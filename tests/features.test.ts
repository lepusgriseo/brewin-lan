import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateSettings } from "../src/settingsData";
import { shownIssues } from "../src/health";
import { Issue } from "../src/types";

test("feature switches default on, and keep a saved off", () => {
  const s = migrateSettings({ powerOn: false, exportsOn: "no" });
  assert.equal(s.powerOn, false);
  assert.equal(s.exportsOn, true);
  assert.equal(s.healthOn && s.rulesOn && s.importOn && s.changeLogOn, true);
});

test("issues shown follow the switches", () => {
  const issue = (code: string): Issue => ({ code, severity: "warn", message: code, path: null });
  const all = [issue("poe-over-budget"), issue("rule-unknown-target"), issue("duplicate-ip")];
  const on = { healthOn: true, powerOn: true, rulesOn: true };
  assert.equal(shownIssues(all, on).length, 3);
  assert.deepEqual(shownIssues(all, { ...on, powerOn: false, rulesOn: false }).map((i) => i.code), ["duplicate-ip"]);
  assert.deepEqual(shownIssues(all, { ...on, healthOn: false }), []);
});
