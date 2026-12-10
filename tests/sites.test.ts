import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_DEVICE_TYPES } from "../src/deviceTypes";
import { deviceFromNote, segmentFromNote } from "../src/parse";
import { buildNetwork, externalPaths, parentLinks } from "../src/network";
import { crossIssues, findSites, inSiteFolder, linkSites, networksRoot, overviewLayout, siteNameProblem, siteOf, SiteNet } from "../src/sites";
import { findIssues } from "../src/health";
import { buildTopology } from "../src/topology";
import { Device, Segment } from "../src/types";

const LAYOUT = { devicesFolder: "Net/Devices", segmentsFolder: "Net/Segments", hubNote: "Home" };
const FOLDERS = ["Net/Devices", "Net/Segments", "Net/Devices/Old", "Net/Lab", "Net/Lab/Devices", "Net/Lab/Segments", "Net/Cabin/Segments", "Net/Notes", "Net/Lab/Pi/Devices"];

const dev = (path: string, fm: Record<string, unknown>): Device =>
  deviceFromNote({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), frontmatter: fm, mtime: 0 }, DEFAULT_DEVICE_TYPES);
const seg = (path: string, fm: Record<string, unknown>): Segment => segmentFromNote({ path, basename: path.split("/").pop()!.replace(/\.md$/, ""), frontmatter: fm, mtime: 0 });

test("networks are folders: the settings' parent, then any folder with its own Devices or Segments", () => {
  assert.equal(networksRoot(LAYOUT), "Net");
  const sites = findSites(LAYOUT, FOLDERS);
  assert.deepEqual(sites.map((s) => [s.name, s.folder, s.main]), [
    ["Home", "Net", true],
    ["Cabin", "Net/Cabin", false],
    ["Lab", "Net/Lab", false],
    ["Pi", "Net/Lab/Pi", false],
  ]);
  const lab = sites.find((s) => s.name === "Lab")!;
  assert.equal(lab.devicesFolder, "Net/Lab/Devices");
  assert.equal(lab.segmentsFolder, "Net/Lab/Segments");
  assert.equal(lab.hub, "Net/Lab/Lab");
  // Net/Devices/Old is filing inside the main network's devices folder, not a network.
  assert.ok(!sites.some((s) => s.folder === "Net/Devices"));
});

test("a vault with one network is one network; devices at the top of the vault never fan out", () => {
  assert.equal(findSites(LAYOUT, ["Net/Devices", "Net/Segments"]).length, 1);
  const flat = findSites({ devicesFolder: "Devices", segmentsFolder: "Segments", hubNote: "" }, ["Lab/Devices"]);
  assert.equal(flat.length, 1);
  assert.equal(flat[0].name, "Network");
});

test("a note belongs to the nearest network folder above it, else the main one", () => {
  const sites = findSites(LAYOUT, FOLDERS);
  assert.equal(siteOf("Net/Devices/Router.md", sites).name, "Home");
  assert.equal(siteOf("Net/Lab/Devices/Router.md", sites).name, "Lab");
  assert.equal(siteOf("Net/Lab/Pi/Devices/Pi.md", sites).name, "Pi");
  assert.equal(siteOf("Home Lab/HomePi.md", sites).name, "Home"); // tagged, filed elsewhere
  assert.equal(siteOf("Net/Labrador.md", sites).name, "Home"); // a prefix isn't a folder
  assert.ok(inSiteFolder("Net/Lab/Devices/Router.md", sites, "devicesFolder"));
  assert.ok(!inSiteFolder("Net/Lab/Router.md", sites, "devicesFolder"));
});

function twoNetworks(): SiteNet[] {
  const sites = findSites(LAYOUT, ["Net/Devices", "Net/Lab/Devices"]);
  const [home, lab] = sites;
  const homeNet = buildNetwork(
    [
      dev("Net/Devices/Router.md", { device: "router", ip: "192.168.0.1/24", mac: "aa:00:00:00:00:01" }),
      dev("Net/Devices/Laptop.md", { device: "laptop", ip: "192.168.0.20/24", uplink: "[[Router]]", mac: "aa:00:00:00:00:20" }),
    ],
    [seg("Net/Segments/LAN.md", { cidr: "192.168.0.0/24" })],
    home
  );
  const labNet = buildNetwork(
    [
      // A Router of its own, so the path in the link below has to do the choosing.
      dev("Net/Lab/Devices/Router.md", { device: "router", ip: "10.9.0.1/24", uplink: "[[Net/Devices/Router|Router]]", uplink_port: 4 }),
      dev("Net/Lab/Devices/Switch.md", { device: "switch", ip: "10.9.0.2/24", uplink: "[[Router]]" }),
      dev("Net/Lab/Devices/Old laptop.md", { device: "laptop", ip: "10.9.0.30/24", mac: "AA:00:00:00:00:20" }),
      dev("Net/Lab/Devices/Probe.md", { device: "server", uplink: "[[Nowhere]]" }),
    ],
    [seg("Net/Lab/Segments/Lab.md", { cidr: "10.9.0.0/24" }), seg("Net/Lab/Segments/Clash.md", { cidr: "192.168.0.128/25" })],
    lab
  );
  return [
    { site: home, net: homeNet },
    { site: lab, net: labNet },
  ];
}

test("an uplink with a path crosses networks even past a same-named device; a bare name stays at home", () => {
  const sites = twoNetworks();
  const links = linkSites(sites);
  assert.equal(links.length, 1);
  const [l] = links;
  assert.equal(l.from.siteName, "Lab");
  assert.equal(l.from.device.title, "Router");
  assert.equal(l.to.siteName, "Home");
  assert.equal(l.to.device.path, "Net/Devices/Router.md");
  assert.equal(l.port, 4);
  assert.equal(sites[1].net.external.length, 1);
  assert.equal(sites[0].net.incoming.length, 1);
  // The Lab's Switch names the Lab's own Router.
  const rows = parentLinks(sites[1].net.devices, externalPaths(sites[1].net));
  assert.equal(rows.find((r) => r.device.title === "Switch")!.parent!.path, "Net/Lab/Devices/Router.md");
  const router = rows.find((r) => r.device.title === "Router")!;
  assert.equal(router.external, true);
  assert.equal(router.detached, false);
  assert.equal(rows.find((r) => r.device.title === "Probe")!.detached, true);
});

test("health: a cross-network uplink isn't 'unresolved'; a link to nowhere still is", () => {
  const sites = twoNetworks();
  linkSites(sites);
  const issues = findIssues(sites[1].net, { types: DEFAULT_DEVICE_TYPES });
  const unresolved = issues.filter((i) => i.code === "uplink-unresolved").map((i) => i.path);
  assert.deepEqual(unresolved, ["Net/Lab/Devices/Probe.md"]);
});

test("checks across networks: overlapping subnets between linked networks, one MAC in two", () => {
  const sites = twoNetworks();
  const links = linkSites(sites);
  const byId = crossIssues(sites, links);
  const home = byId.get(sites[0].site.id)!;
  const lab = byId.get(sites[1].site.id)!;
  assert.deepEqual(home.map((i) => i.code).sort(), ["cross-mac", "cross-overlap"]);
  assert.deepEqual(lab.map((i) => i.code).sort(), ["cross-mac", "cross-overlap"]);
  assert.match(home.find((i) => i.code === "cross-overlap")!.message, /Home's LAN \(192\.168\.0\.0\/24\) overlaps Lab's Clash \(192\.168\.0\.128\/25\)/);
  assert.equal(home.find((i) => i.code === "cross-overlap")!.path, "Net/Segments/LAN.md");
  assert.equal(lab.find((i) => i.code === "cross-overlap")!.path, "Net/Lab/Segments/Clash.md");
  assert.match(lab.find((i) => i.code === "cross-mac")!.message, /Laptop \(Home\) and Old laptop \(Lab\)/);
});

test("checks across networks: overlap between networks that aren't linked is normal", () => {
  const sites = twoNetworks();
  sites[1].net.devices.find((d) => d.title === "Router")!.uplink = null;
  sites[1].net.devices.find((d) => d.title === "Router")!.uplinkPath = null;
  const links = linkSites(sites);
  assert.equal(links.length, 0);
  const all = [...crossIssues(sites, links).values()].flat();
  assert.deepEqual(all.map((i) => i.code), ["cross-mac", "cross-mac"]);
});

test("topology: the far end is drawn as a stub over the device, and incoming links as stubs under theirs", () => {
  const sites = twoNetworks();
  linkSites(sites);
  const opts = { mode: "tree" as const, nodeSpacing: 100, levelSpacing: 100, showInternet: true, types: DEFAULT_DEVICE_TYPES };
  const lab = buildTopology(sites[1].net, opts);
  const stub = lab.nodes.find((n) => n.external)!;
  assert.equal(stub.title, "Router");
  assert.equal(stub.external!.siteName, "Home");
  assert.equal(stub.external!.path, "Net/Devices/Router.md");
  const labRouter = lab.nodes.find((n) => n.id === "Net/Lab/Devices/Router.md")!;
  assert.ok(stub.y < labRouter.y);
  assert.ok(lab.edges.some((e) => e.from === stub.id && e.to === labRouter.id && e.external));
  // Its upstream is the Home network, so the Lab router doesn't get an internet cloud of its own.
  assert.ok(!lab.nodes.some((n) => n.type === "internet"));

  const home = buildTopology(sites[0].net, opts);
  const incoming = home.nodes.find((n) => n.external)!;
  assert.equal(incoming.external!.siteName, "Lab");
  const homeRouter = home.nodes.find((n) => n.id === "Net/Devices/Router.md")!;
  assert.ok(incoming.y > homeRouter.y);
  assert.ok(home.edges.some((e) => e.from === homeRouter.id && e.to === incoming.id && e.external));
});

test("overview: a box per network, a line per linked pair", () => {
  const sites = twoNetworks();
  const links = linkSites(sites);
  const o = overviewLayout(sites, links, (id) => (id === sites[1].site.id ? 2 : 0));
  assert.equal(o.nodes.length, 2);
  assert.deepEqual(o.edges.map((e) => e.labels), [["Router → Router"]]);
  assert.equal(o.nodes[1].issues, 2);
  assert.deepEqual(o.nodes[1].segments, ["10.9.0.0/24", "192.168.0.128/25"]);
  const many = overviewLayout([...sites, ...sites, ...sites], []);
  assert.equal(many.nodes.length, 6);
  assert.ok(many.width > 0 && many.height > 0);
});

test("new network names: not empty, no path characters, not taken", () => {
  const sites = findSites(LAYOUT, FOLDERS);
  assert.equal(siteNameProblem("Office", sites), null);
  assert.match(siteNameProblem(" ", sites)!, /name/);
  assert.match(siteNameProblem("a/b", sites)!, /can't hold/);
  assert.match(siteNameProblem("lab", sites)!, /already/);
});

test("search covers every network, the one being looked at first on a tie", async () => {
  const { searchSites } = await import("../src/search");
  const sites = twoNetworks();
  linkSites(sites);
  const hits = searchSites(sites, sites[1].site.id, "router");
  assert.deepEqual(hits.slice(0, 2).map((h) => [h.siteName, h.hit.kind === "device" ? h.hit.device.path : ""]), [
    ["Lab", "Net/Lab/Devices/Router.md"],
    ["Home", "Net/Devices/Router.md"],
  ]);
  const mac = searchSites(sites, sites[0].site.id, "aa:00:00:00:00:20");
  assert.deepEqual(mac.map((h) => h.siteName).sort(), ["Home", "Lab"]);
});
