import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, DEFAULT_SECTIONS, PAGE_BREAK, ReportInput } from "../src/report.ts";
import { customerFrom, nextRevision, recordText, reportsFrom, secretKeys } from "../src/customer.ts";
import { findIssues } from "../src/health.ts";
import { NET as NETWORK, TYPES, note } from "./fixtures.ts";
import { deviceFromNote } from "../src/parse.ts";
import { buildNetwork } from "../src/network.ts";

const business = { name: "Quay IT", logo: "", preparedBy: "A. Engineer", footer: "Quay IT · confidential" };
const customer = customerFrom({ customer: "Harbour Dental", site_address: "12 Quay Street", contact: "Sam Rowe", contact_phone: "01234 567890", isp: "FTTP" });

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    net: NETWORK, types: TYPES, customer, business, sections: DEFAULT_SECTIONS, issues: [], supplies: [], domain: "home.arpa",
    today: "2026-12-18", revision: 1, since: null, history: [], note: "", diagram: "Topology (tree).svg", vlanDiagram: null, ...over,
  };
}

test("the cover names the customer, the preparer, the date and the revision", () => {
  const md = buildReport(input());
  assert.match(md, /## Harbour Dental/);
  assert.match(md, /\*\*Site:\*\* 12 Quay Street/);
  assert.match(md, /\*\*Prepared by:\*\* A\. Engineer, Quay IT/);
  assert.match(md, /\*\*Revision:\*\* r1/);
  assert.match(md, /cssclasses:\n  - brewin-lan-report/);
});

test("big sections start a new page and short ones follow on, so no sheet holds one small table", () => {
  const md = buildReport(input());
  const breaks = (md.match(/lan-pagebreak/g) ?? []).length;
  assert.ok(breaks >= 2 && breaks <= 4, `${breaks} breaks`);
  assert.ok(md.indexOf("## Summary") < md.indexOf(PAGE_BREAK), "cover and summary share the first page");
  assert.ok(!md.startsWith(PAGE_BREAK));
});

test("the sections follow in order, and the footer closes the document", () => {
  const md = buildReport(input());
  const order = ["# Network documentation", "## Summary", "## Network diagram", "## Address plan", "## Devices", "## Document control"].map((h) => md.indexOf(h));
  assert.ok(order.every((n) => n >= 0), "all present");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(md.includes(PAGE_BREAK));
  assert.ok(md.trimEnd().endsWith("Quay IT · confidential</p>"));
});

test("a section switched off, or with nothing in it, is left out rather than printed empty", () => {
  const md = buildReport(input({ sections: { ...DEFAULT_SECTIONS, addressPlan: false, diagram: false } }));
  assert.ok(!md.includes("## Address plan"));
  assert.ok(!md.includes("## Network diagram"));
  assert.ok(!md.includes("## Findings"), "findings default off");
  assert.ok(!md.includes("## Power and PoE"), "no PoE supplies, no section");
  assert.ok(!/^\|( — \|)+$/m.test(md), "no row of nothing but dashes");
});

test("the diagram is embedded by file name, with no raw wiki links elsewhere", () => {
  const md = buildReport(input());
  assert.ok(md.includes("![[Topology (tree).svg]]"));
  assert.ok(!md.replace("![[Topology (tree).svg]]", "").includes("[["));
});

test("the inventory carries make, model, serial, firmware and warranty", () => {
  const sw = deviceFromNote(note("Core", { device: "switch", ip: "192.168.0.9/24", make: "Zyxel", model: "XGS1250-12", serial: "S123", firmware: "V1.0", warranty: "2028-03-31" }), TYPES);
  const md = buildReport(input({ net: buildNetwork([sw], []) }));
  assert.match(md, /\| Core \| .* \| Zyxel XGS1250-12 \| S123 \| V1\.0 \| 2028-03-31 \|/);
});

test("a password in a device note is never printed, and Health asks for it to be moved", () => {
  const d = deviceFromNote(note("Router", { device: "router", ip: "192.168.0.1/24", password: "hunter2", "wifi psk": "swordfish" }), TYPES);
  assert.deepEqual(d.secretKeys.sort(), ["password", "wifi psk"]);
  const net = buildNetwork([d], []);
  const md = buildReport(input({ net, sections: { ...DEFAULT_SECTIONS, findings: true }, issues: findIssues(net, { types: TYPES }) }));
  assert.ok(!md.includes("hunter2") && !md.includes("swordfish"));
  assert.ok(findIssues(net, { types: TYPES }).some((x) => x.code === "secret-in-note"));
  assert.ok(!md.includes("password"), "the finding about it is internal, not for the customer");
});

test("the change history lists only what happened after the last report", () => {
  const d = deviceFromNote(note("Router", { device: "router", ip: "192.168.0.1/24", changes: ["2026-11-01 · moved to .2", "2026-12-10 · firmware updated"] }), TYPES);
  const md = buildReport(input({ net: buildNetwork([d], []), since: "2026-11-15", revision: 2 }));
  assert.match(md, /## Changes since 2026-11-15/);
  assert.ok(md.includes("firmware updated") && !md.includes("moved to .2"));
});

test("document control keeps earlier revisions and adds this one once", () => {
  const history = [{ date: "2026-11-15", revision: 1, note: "First issue" }];
  const md = buildReport(input({ revision: 2, history, note: "Added the new switch" }));
  assert.match(md, /\| r1 \| 2026-11-15 \| First issue \|/);
  assert.match(md, /\| r2 \| 2026-12-18 \| Added the new switch \|/);
  const again = buildReport(input({ revision: 2, history: [...history, { date: "2026-12-18", revision: 2, note: "" }], note: "Added the new switch" }));
  assert.equal(again.split("| r2 |").length, 2);
});

test("customer details and report records round-trip through the hub note's properties", () => {
  assert.equal(customerFrom({ customer: "  Acme ", contact_phone: 1234 }).contactPhone, "1234");
  assert.equal(customerFrom(null).name, "");
  const records = reportsFrom(["2026-12-18 · r2 · added a switch", "2026-11-15 · r1", "junk"]);
  assert.deepEqual(records.map((r) => r.revision), [1, 2]);
  assert.equal(recordText(records[1]), "2026-12-18 · r2 · added a switch");
  assert.deepEqual(nextRevision(records), { revision: 3, since: "2026-12-18" });
  assert.deepEqual(nextRevision([]), { revision: 1, since: null });
  assert.deepEqual(secretKeys({ ip: "x", "API key": "y", token: "z", keyboard: "ok" }), ["API key", "token"]);
});
