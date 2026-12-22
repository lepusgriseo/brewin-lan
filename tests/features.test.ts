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

test("report settings: defaults, and a hand-edited data.json can't break them", () => {
  const d = migrateSettings({});
  assert.equal(d.reportsOn, true);
  assert.equal(d.reportSections.addressPlan, true);
  assert.equal(d.reportSections.findings, false);
  const odd = migrateSettings({ reportsOn: "no", businessName: 7, reportSections: { findings: true, bogus: true, summary: "yes" } });
  assert.equal(odd.reportsOn, true);
  assert.equal(odd.businessName, "");
  assert.equal(odd.reportSections.findings, true);
  assert.equal(odd.reportSections.summary, true, "a non-boolean falls back to the default");
  assert.ok(!("bogus" in odd.reportSections));
});

