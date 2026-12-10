// What can be wrong with the routing as recorded: routes that won't install, neighbours that won't
// form, and traffic the Rules tab allows that the routing can't deliver. Pure.

import { FhrpGroup } from "./fhrp";
import { formatCidr, intToIp, ipToInt } from "./ip";
import { Network, segmentLabel } from "./network";
import { ruleTargets, verdictOf } from "./rules";
import { Analysis, effectiveRouterId, eigrpStatementFor, formatArea, L3If, ospfStatementFor, prefixOf, targetAddress, trace, validRouterId } from "./routing";
import type { Device, Issue, Segment } from "./types";

/** The router(s) that are a segment's gateway: whoever holds its address, else the members of the group that owns it as a virtual address (active first). */
export function gatewayRouters(a: Analysis, groups: FhrpGroup[], segment: Segment): Device[] {
  if (!segment.gateway) return [];
  const gw = ipToInt(segment.gateway);
  if (gw === null) return [];
  const owner = a.ifs.find((l) => l.ip === gw);
  if (owner) return [owner.device];
  const g = groups.find((x) => x.vip === segment.gateway && x.active);
  if (!g) return [];
  return [g.active as (typeof g.members)[number], ...g.members.filter((m) => m !== g.active)].map((m) => m.device);
}

export function routingIssues(net: Network, a: Analysis, groups: FhrpGroup[]): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, message: string, path: string | null, otherPath?: string | null) => issues.push({ code, severity, message, path, otherPath });
  const ifsOf = (d: Device): L3If[] => a.ifs.filter((l) => l.device.path === d.path);

  // ── Static routes ──
  for (const r of a.rejected) {
    const bad = /isn't a network|isn't an address/.test(r.why);
    add(bad ? "warn" : "error", bad ? "route-invalid" : "static-next-hop-unreachable", `${r.device.title}'s route to ${r.route.to} via ${r.route.via} won't be installed: ${r.why}.`, r.device.path);
  }
  for (const d of a.routers) {
    const table = a.tables.get(d.path) ?? [];
    for (const r of d.routing.routes) {
      const to = prefixOf(r.to);
      if (!to) continue;
      const installed = table.find((x) => x.source === "static" && x.prefix.network === to.network && x.prefix.prefix === to.prefix);
      if (installed?.recursive) {
        add("info", "static-recursive", `${d.title}'s next hop ${r.via} for ${r.to} isn't on a connected network; the route only works through another route to it.`, d.path);
      }
      const conn = ifsOf(d).find((l) => l.cidr.network === to.network && l.cidr.prefix === to.prefix);
      if (conn) add("info", "static-redundant", `${d.title} has a static route to ${r.to}, which it's already connected to; the connected route wins.`, d.path);
      if (!installed && !conn && r.distance !== null && r.distance > 1) {
        const winner = table.find((x) => x.prefix.network === to.network && x.prefix.prefix === to.prefix);
        if (winner && winner.source !== "static" && a.rejected.every((x) => x.route !== r)) {
          add("info", "static-floating", `${d.title}'s route to ${r.to} (distance ${r.distance}) is a floating static: it stands by behind the ${winner.source.toUpperCase()} route and takes over if that goes.`, d.path);
        }
      }
    }
  }

  // ── Router IDs ──
  for (const p of ["ospf", "eigrp", "bgp"] as const) {
    const seen = new Map<string, Device[]>();
    for (const d of a.routers) {
      const cfg = d.routing[p];
      if (!cfg) continue;
      if (cfg.routerId && !validRouterId(cfg.routerId)) add("warn", "router-id-invalid", `${d.title}'s ${p.toUpperCase()} router ID "${cfg.routerId}" isn't a dotted quad like 1.1.1.1.`, d.path);
      const rid = effectiveRouterId(d, cfg.routerId);
      if (rid.id) seen.set(rid.id, [...(seen.get(rid.id) ?? []), d]);
    }
    for (const [rid, who] of seen) {
      if (who.length < 2) continue;
      const derived = who.some((d) => !d.routing[p]?.routerId);
      add(
        p === "eigrp" ? "warn" : "error",
        "router-id-duplicate",
        `${who.map((d) => d.title).join(" and ")} share ${p.toUpperCase()} router ID ${rid}${derived ? " (taken from the highest address, as IOS does)" : ""}. ${p === "ospf" ? "OSPF can't tell them apart: adjacencies flap and routes go missing." : p === "bgp" ? "BGP refuses a session between them." : "EIGRP drops external routes from a router with its own ID."} Set a router ID on each.`,
        who[0].path,
        who[1].path
      );
    }
  }

  // ── OSPF and EIGRP: statements that match nothing, adjacencies that won't form ──
  for (const d of a.routers) {
    const mine = ifsOf(d);
    const ospf = d.routing.ospf;
    if (ospf) {
      for (const n of ospf.networks) {
        if (!mine.some((l) => ospfStatementFor(ospf, l) === n)) add("warn", "ospf-network-unused", `${d.title}'s OSPF network ${n.network} (area ${formatArea(n.area)}) matches none of its interfaces, so it does nothing.`, d.path);
      }
      if (ospf.networks.length && ospf.networks.every((n) => n.area === null)) add("warn", "ospf-no-area", `${d.title}'s OSPF networks have no area.`, d.path);
      if (ospf.defaultOriginate && !(a.tables.get(d.path) ?? []).some((r) => r.prefix.prefix === 0)) {
        add("info", "ospf-default-without-default", `${d.title} has default-information originate, but no default route of its own, so it advertises none (unless "always" is set on the router).`, d.path);
      }
    }
    const eigrp = d.routing.eigrp;
    if (eigrp) {
      if (eigrp.as === null) add("warn", "eigrp-no-as", `${d.title} runs EIGRP with no AS number.`, d.path);
      for (const n of eigrp.networks) {
        if (!mine.some((l) => eigrpStatementFor(eigrp, l) === n)) add("warn", "eigrp-network-unused", `${d.title}'s EIGRP network ${n.network} matches none of its interfaces, so it does nothing.`, d.path);
      }
    }
    const bgp = d.routing.bgp;
    if (bgp) {
      if (bgp.as === null) add("warn", "bgp-no-as", `${d.title} runs BGP with no AS number.`, d.path);
      const table = a.tables.get(d.path) ?? [];
      for (const n of bgp.networks) {
        const c = prefixOf(n);
        if (!c) add("warn", "route-invalid", `${d.title}'s BGP network "${n}" isn't a network.`, d.path);
        else if (!table.some((r) => r.prefix.network === c.network && r.prefix.prefix === c.prefix)) {
          add("warn", "bgp-network-missing", `${d.title} advertises ${formatCidr(c)} in BGP, but has no route to exactly that prefix, so BGP won't send it. Add a matching route (a static to Null0 for a summary).`, d.path);
        }
      }
    }
  }

  const pair = (x: { a: L3If; b: L3If }) => [x.a.device.path, x.b.device.path].sort().join("|");
  for (const adj of a.adjacencies) {
    // Passive on a LAN two routers share is normal when they're neighbours over another link.
    const elsewhere = a.adjacencies.some((o) => o !== adj && o.protocol === adj.protocol && o.up && pair(o) === pair(adj));
    for (const p of adj.problems) {
      if (p.code.endsWith("passive-transit") && elsewhere) continue;
      add(p.severity, p.code, `${adj.protocol.toUpperCase()} between ${adj.a.device.title} and ${adj.b.device.title} on ${adj.a.label}: ${p.text}${adj.up ? "." : ", so they won't become neighbours."}`, adj.a.device.path, adj.b.device.path);
    }
  }

  // OSPF areas have to meet at area 0.
  const areasOf = new Map<string, Set<number>>();
  for (const l of a.ifs) {
    const cfg = l.device.routing.ospf;
    const n = cfg ? ospfStatementFor(cfg, l) : null;
    if (!n || n.area === null) continue;
    areasOf.set(l.device.path, (areasOf.get(l.device.path) ?? new Set()).add(n.area));
  }
  const allAreas = new Set([...areasOf.values()].flatMap((s) => [...s]));
  if (allAreas.size > 1) {
    for (const area of allAreas) {
      if (area === 0) continue;
      const inArea = [...areasOf].filter(([, s]) => s.has(area));
      if (!inArea.some(([, s]) => s.has(0))) {
        const first = a.routers.find((d) => d.path === inArea[0][0]) as Device;
        add("warn", "ospf-area-detached", `OSPF area ${area} has no router that's also in area 0, so its routes can't reach the other areas. An ABR needs an interface in area 0 (or a virtual link).`, first.path);
      }
    }
    if (!allAreas.has(0)) add("warn", "ospf-no-backbone", `OSPF runs areas ${[...allAreas].join(", ")} but no area 0; areas only swap routes through the backbone.`, a.routers.find((d) => areasOf.has(d.path))?.path ?? null);
  }

  for (const s of a.sessions) {
    for (const p of s.problems) {
      add(p.severity, p.code, `BGP from ${s.from.title} to ${s.neighbour.ip}${s.peer && s.peer.path !== s.from.path ? ` (${s.peer.title})` : ""}: ${p.text}.`, s.from.path, s.peer?.path ?? null);
    }
  }

  // ── What the Rules tab allows, against what the routing can deliver ──
  const traced = new Set<string>();
  for (const from of net.segments) {
    const starts = gatewayRouters(a, groups, from);
    const start = starts[0];
    if (!start) continue;
    for (const to of ruleTargets(net)) {
      if (verdictOf(from, to) !== "allow") continue;
      const dest = targetAddress(to.segment);
      if (dest === null) continue;
      if (to.segment) {
        const gws = gatewayRouters(a, groups, to.segment);
        if (gws.some((g) => g.path === start.path)) continue; // the same router: connected both ways
      }
      const t = trace(a, start, dest);
      const toName = to.segment ? segmentLabel(to.segment) : "the internet";
      // Leaving through an undocumented next hop is the way out for the internet, but for a
      // segment that lives here it means a default route is swallowing traffic with nowhere better to go.
      if (t.end === "no-route" || t.end === "loop" || (t.end === "leaves" && to.segment)) {
        add(t.end === "loop" ? "error" : "warn", t.end === "loop" ? "routing-loop" : "rule-unroutable", `${segmentLabel(from)} may reach ${toName}, but ${t.why}.`, from.path, t.at?.path ?? null);
        continue;
      }
      // Replies have to come back: from the far gateway to this segment.
      if (!to.segment || !from.cidr) continue;
      const back = gatewayRouters(a, groups, to.segment)[0];
      const home = targetAddress(from);
      if (!back || home === null) continue;
      const k = `${back.path}>${from.path}`;
      if (traced.has(k)) continue;
      traced.add(k);
      const r = trace(a, back, home);
      if (r.end === "no-route" || r.end === "loop" || r.end === "leaves") {
        add(r.end === "loop" ? "error" : "warn", r.end === "loop" ? "routing-loop" : "rule-no-return", `${segmentLabel(from)} may reach ${toName}, but the replies can't get back: ${r.why}.`, from.path, r.at?.path ?? null);
      }
    }
  }
  return issues;
}

/** For the profile: a route table in the style of `show ip route`. */
export function routeLines(a: Analysis, device: Device): string[] {
  const table = a.tables.get(device.path);
  if (!table) return [];
  return table.map((r) => {
    const pfx = formatCidr(r.prefix);
    if (r.source === "connected") return `C    ${pfx} is directly connected`;
    const code = r.source === "eigrp-ex" ? "D EX" : r.source === "static" ? (r.prefix.prefix === 0 ? "S*" : "S") : r.source === "ospf" ? "O" : r.source === "eigrp" ? "D" : "B";
    const via = `${intToIp(r.via as number)}${r.viaTitle ? ` (${r.viaTitle})` : ""}`;
    return `${code.padEnd(4)} ${pfx} [${r.ad}/${r.metric}] via ${via}`;
  });
}

/** For the profile: each neighbour relationship and whether it'd come up. */
export function neighbourLines(a: Analysis, device: Device): { ok: boolean; text: string }[] {
  const out: { ok: boolean; text: string }[] = [];
  for (const adj of a.adjacencies) {
    const [me, them] = adj.a.device.path === device.path ? [adj.a, adj.b] : adj.b.device.path === device.path ? [adj.b, adj.a] : [null, null];
    if (!me || !them) continue;
    const why = adj.problems.map((p) => p.text).join("; ");
    out.push({ ok: adj.up, text: `${adj.protocol.toUpperCase()} ${them.device.title} on ${me.label}${why ? ` — ${why}` : ""}` });
  }
  for (const s of a.sessions) {
    if (s.from.path !== device.path) continue;
    const why = s.problems.map((p) => p.text).join("; ");
    out.push({ ok: s.up, text: `BGP ${s.neighbour.ip}${s.peer ? ` (${s.peer.title})` : ""} ${s.ibgp ? "iBGP" : `eBGP AS ${s.neighbour.remoteAs ?? "?"}`}${why ? ` — ${why}` : ""}` });
  }
  return out;
}
