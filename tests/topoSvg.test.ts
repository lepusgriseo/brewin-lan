import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTopology } from "../src/topology";
import { topologySvg } from "../src/topoSvg";
import { NET, TYPES } from "./fixtures";

const PALETTE = { background: "#fff", text: "#111", muted: "#666", card: "#f5f5f5", border: "#ccc", font: "monospace" };
const opts = (mode: "tree" | "vlan") => ({ mode, nodeSpacing: 140, levelSpacing: 120, showInternet: true, types: TYPES, includeRetired: false });

test("a standalone SVG: every device, every link, colours resolved, text escaped", () => {
  const topo = buildTopology(NET, opts("tree"));
  const svg = topologySvg(topo, { palette: PALETTE, colour: (s) => (s ? "#0a7" : "#888"), icon: (t) => (t === "router" ? '<path d="M0 0h24"/>' : null), title: "Home <LAN> & lab", nodeSpacing: 140 });
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes("<title>Home &lt;LAN&gt; &amp; lab</title>"));
  for (const n of topo.nodes) assert.ok(svg.includes(`>${n.title}</text>`), n.title);
  assert.equal((svg.match(/<line /g) ?? []).length, topo.edges.length);
  assert.ok(svg.includes('<path d="M0 0h24"/>'));
  assert.ok(!svg.includes("var("));
});

test("VLAN mode draws a band per segment", () => {
  const topo = buildTopology(NET, opts("vlan"));
  const svg = topologySvg(topo, { palette: PALETTE, colour: () => "#0a7", icon: () => null, title: "x", nodeSpacing: 140 });
  for (const b of topo.bands) assert.ok(svg.includes(`>${b.label}</text>`), b.label);
});

test("the picture is at least as wide as its title, so a small network's heading isn't cut off", () => {
  const topo = buildTopology(NET, opts("tree"));
  const title = "A very long customer name · tree · 2026-12-18 · revision 12";
  const svg = topologySvg(topo, { palette: PALETTE, colour: () => "#0a7", icon: () => null, title, nodeSpacing: 140 });
  assert.ok(Number(/ width="([\d.]+)"/.exec(svg)?.[1]) >= title.length * 8);
});
