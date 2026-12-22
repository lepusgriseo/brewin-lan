// Everything that can be wrong with the network as documented. Pure, and deliberately opinionated
// about severity:
//
//   error — two things cannot both be true (a duplicate address, two devices on one port)
//   warn  — the documentation contradicts itself or the addressing plan (a static address inside
//           the DHCP pool, an uplink pointing at nothing)
//   info  — a gap rather than a fault (no MAC recorded, so no DHCP reservation can be exported)
//
// The point of the split is that `error` should be empty on a healthy network, so a non-empty
// error list means something really is broken rather than merely undocumented.

import { unknownTargets } from "./rules";
import { runIssues } from "./runs";
import { findType, hostsOthers, isManageable, DeviceType } from "./deviceTypes";
import { cidrsOverlap, inRange, inSubnet, intToIp, ipToInt } from "./ip";
import { externalPaths, inPool, isReserved, Network, nextFreeIn, parentLinks, segmentKey, segmentLabel } from "./network";
import { formatSpeed, formatSpeeds, linkVerdict, resolvePort } from "./ports";
import { standardsClash } from "./ethernet";
import { bundleVerdict, channelOf, DEFAULT_PRIORITY, electRoot, MODES, validPriority } from "./switching";
import { formatWatts, poeSupplies } from "./power";
import { fhrpGroups, fhrpIssues, virtualAddresses } from "./fhrp";
import { analyse, hasRouting, ROUTING_TYPES } from "./routing";
import { routingIssues } from "./routingHealth";
import { linkVlanIssues, undefinedVlanIssues, vlanPathIssues } from "./vlans";
import { Fix, Issue, Segment } from "./types";

export interface HealthOptions {
  types: DeviceType[];
  /** Retired kit is documentation, not a fault — its addresses don't clash with anything. */
  includeRetired?: boolean;
}

const ORDER: Record<string, number> = { error: 0, warn: 1, info: 2 };

/** The issues to show, given which features are switched on: none with health checks off. */
export function shownIssues(issues: Issue[], on: { healthOn: boolean; powerOn: boolean; rulesOn: boolean }): Issue[] {
  if (!on.healthOn) return [];
  return issues.filter((i) => (on.powerOn || !i.code.startsWith("poe-")) && (on.rulesOn || !i.code.startsWith("rule-")));
}

export function findIssues(net: Network, opts: HealthOptions): Issue[] {
  const issues: Issue[] = [];
  const live = net.placements.filter((p) => opts.includeRetired || p.device.status !== "retired");
  const add = (severity: Issue["severity"], code: string, message: string, path: string | null, otherPath?: string | null, fix?: Fix | null): void => {
    issues.push(fix ? { code, severity, message, path, otherPath, fix } : { code, severity, message, path, otherPath });
  };
  // Where a device on a segment could move to: the next address outside the pool nobody holds.
  const moveTo = (segment: Segment, path: string, title: string): Fix | null => {
    const free = nextFreeIn(net, segment, { avoidPool: true });
    if (!free || !segment.cidr) return null;
    return { kind: "address", path, cidr: `${free}/${segment.cidr.prefix}`, label: `Move ${title} to ${free}` };
  };

  // A password in a device note is copied into every backup and every report's source.
  for (const d of net.devices) {
    if (d.secretKeys.length) add("warn", "secret-in-note", `${d.title} has ${d.secretKeys.map((k) => `"${k}"`).join(", ")} in its note. Keep credentials in a password manager: reports leave them out, but backups and syncs don't.`, d.path);
  }

  // ── Address clashes ────────────────────────────────────────────────────────
  const byIp = new Map<number, typeof live>();
  for (const p of live) {
    if (p.ipInt === null) continue;
    byIp.set(p.ipInt, [...(byIp.get(p.ipInt) ?? []), p]);
  }
  for (const [ip, holders] of [...byIp].sort((a, b) => a[0] - b[0])) {
    if (holders.length < 2) continue;
    const who = holders.map((h) => `${h.device.title} (${h.iface.name})`).join(", ");
    const mover = holders[1];
    const fix = mover.segment && mover.iface === mover.device.ifaces[0] ? moveTo(mover.segment, mover.device.path, mover.device.title) : null;
    add("error", "duplicate-ip", `${intToIp(ip)} is claimed by ${holders.length} interfaces: ${who}.`, holders[0].device.path, holders[1].device.path, fix);
  }

  const byMac = new Map<string, typeof live>();
  for (const p of live) {
    if (!p.iface.mac) continue;
    byMac.set(p.iface.mac, [...(byMac.get(p.iface.mac) ?? []), p]);
  }
  for (const [mac, holders] of [...byMac].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (holders.length < 2) continue;
    const who = [...new Set(holders.map((h) => h.device.title))].join(", ");
    if (new Set(holders.map((h) => h.device.path)).size < 2) continue; // two records of one NIC
    add("error", "duplicate-mac", `MAC ${mac} is recorded on more than one device: ${who}.`, holders[0].device.path, holders[1].device.path);
  }

  // ── Addresses against their segment ────────────────────────────────────────
  for (const p of live) {
    const { device, iface, segment, ipInt } = p;
    // Fixes write the flat `ip:` field, which is the first interface; others are edited by hand.
    const primary = iface === device.ifaces[0];
    if (iface.vlan !== null && !net.segments.some((s) => s.vlanId === iface.vlan)) {
      add("warn", "unknown-vlan", `${device.title} (${iface.name}) is tagged VLAN ${iface.vlan}, which has no segment note.`, device.path);
    }
    if (ipInt === null) continue;
    if (!segment) {
      // A router's point-to-point link (/30, /31) is a link, not a segment: no note is expected.
      if (iface.prefix !== null && iface.prefix >= 30 && (ROUTING_TYPES.includes(device.type) || hasRouting(device.routing))) continue;
      add("warn", "no-segment", `${iface.ip} on ${device.title} falls in no known segment — no segment note covers it.`, device.path);
      continue;
    }
    if (segment.cidr && !inSubnet(ipInt, segment.cidr)) {
      add(
        "error",
        "ip-outside-segment",
        `${device.title} (${iface.name}) is on ${segmentLabel(segment)} but ${iface.ip} is outside ${segment.cidrText}.`,
        device.path,
        segment.path,
        primary ? moveTo(segment, device.path, device.title) : null
      );
    }
    if (iface.prefix !== null && segment.cidr && iface.prefix !== segment.cidr.prefix) {
      add(
        "warn",
        "prefix-mismatch",
        `${device.title} (${iface.name}) uses /${iface.prefix} but ${segmentLabel(segment)} is ${segment.cidrText}.`,
        device.path,
        null,
        primary ? { kind: "address", path: device.path, cidr: `${iface.ip}/${segment.cidr.prefix}`, label: `Use /${segment.cidr.prefix}` } : null
      );
    }
    if (iface.assign !== "dhcp" && inPool(ipInt, segment)) {
      const how = iface.assign === "unknown" ? "an address" : `a ${iface.assign} address`;
      add(
        "warn",
        "static-in-pool",
        `${device.title} holds ${how}, ${iface.ip}, inside the DHCP pool of ${segmentLabel(segment)} — the server can hand it to something else.`,
        device.path,
        segment.path,
        // With a MAC, the address can stay where it is as a reservation; without one it has to move.
        iface.mac
          ? { kind: "assign", path: device.path, assign: "reserved", label: `Reserve ${iface.ip} for ${iface.mac}` }
          : primary
            ? moveTo(segment, device.path, device.title)
            : null
      );
    }
    if (iface.assign === "dhcp" && segment.pool && !inRange(ipInt, segment.pool) && !isReserved(ipInt, segment)) {
      add(
        "info",
        "dhcp-outside-pool",
        `${device.title} is marked DHCP but ${iface.ip} is outside the pool of ${segmentLabel(segment)}.`,
        device.path,
        null,
        iface.mac
          ? { kind: "assign", path: device.path, assign: "reserved", label: `Reserve ${iface.ip} for ${iface.mac}` }
          : { kind: "assign", path: device.path, assign: "static", label: "Mark it static" }
      );
    }
  }

  // ── The segment notes themselves ───────────────────────────────────────────
  for (const segment of net.segments) {
    if (!segment.cidr) {
      add("warn", "segment-no-cidr", `${segment.title} has no usable CIDR${segment.cidrText ? ` (\`${segment.cidrText}\`)` : ""} — nothing can be checked against it.`, segment.path);
      continue;
    }
    const gateway = segment.gateway === null ? null : ipToInt(segment.gateway);
    if (segment.gateway !== null && gateway === null) {
      add("warn", "segment-gateway-invalid", `${segment.title} has an unreadable gateway: \`${segment.gateway}\`.`, segment.path);
    } else if (gateway !== null && !inSubnet(gateway, segment.cidr)) {
      add("error", "gateway-outside-cidr", `${segmentLabel(segment)} has gateway ${segment.gateway}, which is outside ${segment.cidrText}.`, segment.path);
    }
    if (segment.pool && (!inSubnet(segment.pool.start, segment.cidr) || !inSubnet(segment.pool.end, segment.cidr))) {
      add("warn", "pool-outside-cidr", `The DHCP pool of ${segmentLabel(segment)} (\`${segment.poolText}\`) is not inside ${segment.cidrText}.`, segment.path);
    }
    for (const range of segment.reserved) {
      if (!inSubnet(range.start, segment.cidr) || !inSubnet(range.end, segment.cidr)) {
        add("warn", "reserved-outside-cidr", `A reserved range of ${segmentLabel(segment)} is outside ${segment.cidrText}.`, segment.path);
      }
    }
    if (segment.pool && segment.reserved.some((r) => r.start <= (segment.pool as { end: number }).end && r.end >= (segment.pool as { start: number }).start)) {
      add("info", "pool-overlaps-reserved", `The DHCP pool of ${segmentLabel(segment)} overlaps a reserved range — the reservation wins, so the pool is smaller than it looks.`, segment.path);
    }
  }

  for (let i = 0; i < net.segments.length; i++) {
    for (let j = i + 1; j < net.segments.length; j++) {
      const a = net.segments[i];
      const b = net.segments[j];
      if (a.cidr && b.cidr && cidrsOverlap(a.cidr, b.cidr)) {
        add("warn", "segments-overlap", `${segmentLabel(a)} (${a.cidrText}) overlaps ${segmentLabel(b)} (${b.cidrText}).`, a.path, b.path);
      }
      if (a.vlanId !== null && a.vlanId === b.vlanId) {
        add("error", "duplicate-vlan-id", `VLAN ${a.vlanId} is defined twice: ${a.title} and ${b.title}.`, a.path, b.path);
      }
    }
  }

  // ── Uplinks and ports ──────────────────────────────────────────────────────
  const devices = net.devices.filter((d) => opts.includeRetired || d.status !== "retired");
  const links = parentLinks(devices, externalPaths(net));
  // Keyed by "<device path>#<port>". Both ends of every link are recorded here, because a port is
  // occupied whether the cable arrives or leaves: a switch's own uplink port is not free for a
  // laptop just because the switch is the one that named it.
  const portClaims = new Map<string, { title: string; path: string }[]>();
  const claimPort = (ownerPath: string, port: number, claim: { title: string; path: string }): void => {
    const key = `${ownerPath}#${port}`;
    portClaims.set(key, [...(portClaims.get(key) ?? []), claim]);
  };

  for (const link of links) {
    const { device, parent } = link;
    if (link.cutParent !== null) {
      const other = net.byPath.get(link.cutParent);
      add(
        "error",
        "uplink-cycle",
        link.cutParent === device.path
          ? `${device.title} names itself as its own uplink.`
          : `${device.title} and ${other?.title ?? link.cutParent} form an uplink loop — the diagram cuts it to draw.`,
        device.path,
        link.cutParent
      );
    }
    if (link.detached) {
      add("warn", "uplink-unresolved", `${device.title} uplinks to "${device.uplinkPath ?? device.uplink}", which matches no device note in this network or another.`, device.path);
    }
    if (parent) {
      if (!hostsOthers(parent.type, opts.types)) {
        add("warn", "uplink-not-a-host", `${device.title} uplinks to ${parent.title}, which is a ${findType(parent.type, opts.types).label.toLowerCase()} — nothing plugs into that.`, device.path, parent.path);
      }
      if (link.port !== null) {
        if (link.port < 1 || (parent.ports !== null && link.port > parent.ports)) {
          add("warn", "port-out-of-range", `${device.title} claims port ${link.port} on ${parent.title}, which has ${parent.ports ?? "an unknown number of"} ports.`, device.path, parent.path);
        }
        claimPort(parent.path, link.port, { title: device.title, path: device.path });
      }
      // Both ends known? Then the cable itself can be checked — the two most expensive mistakes
      // here are a medium mismatch (which needs hardware, not a cable) and assuming a link runs at
      // the faster end's headline speed when it can only run at what both ends support.
      if (link.port !== null && link.localPort !== null) {
        const far = resolvePort(parent, link.port);
        const near = resolvePort(device, link.localPort);
        const verdict = linkVerdict(near, far);
        if (!verdict.ok && verdict.reason === "medium") {
          add(
            "error",
            "link-medium-mismatch",
            `${device.title} port ${link.localPort} is ${near.medium} but ${parent.title} port ${link.port} is ${far.medium} — that link needs a transceiver or a media converter, not a cable.`,
            device.path,
            parent.path
          );
        } else if (!verdict.ok && verdict.reason === "speed") {
          add(
            "error",
            "link-speed-mismatch",
            `${device.title} port ${link.localPort} (${formatSpeeds(near.speeds)}) and ${parent.title} port ${link.port} (${formatSpeeds(
              far.speeds
            )}) have no speed in common, so the link cannot come up.`,
            device.path,
            parent.path
          );
        } else if (verdict.ok && standardsClash(near.standard, far.standard)) {
          add(
            "warn",
            "link-optics-mismatch",
            `${device.title} port ${link.localPort} and ${parent.title} port ${link.port} won't usually link: ${standardsClash(near.standard, far.standard)}.`,
            device.path,
            parent.path
          );
        } else if (verdict.ok && verdict.speed !== null && verdict.limitedBy !== null) {
          const slow = verdict.limitedBy === "near" ? `${device.title} port ${link.localPort}` : `${parent.title} port ${link.port}`;
          add(
            "info",
            "link-speed-limited",
            `The link between ${device.title} and ${parent.title} runs at ${formatSpeed(verdict.speed)} — ${slow} tops out there, though the other end goes faster.`,
            device.path,
            parent.path
          );
        }
      }
      // Protocols on the ports at either end that decide whether the link carries anything.
      const farPort = link.port !== null ? resolvePort(parent, link.port) : null;
      const nearPort = link.localPort !== null ? resolvePort(device, link.localPort) : null;
      if (farPort?.shutdown) add("warn", "port-shutdown-in-use", `${device.title} plugs into ${parent.title} port ${link.port}, which is shut down.`, device.path, parent.path);
      if (nearPort?.shutdown) add("warn", "port-shutdown-in-use", `${device.title} port ${link.localPort} carries its uplink to ${parent.title} but is shut down.`, device.path);
      const bridge = isManageable(device.type, opts.types) && device.managed !== false && hostsOthers(device.type, opts.types);
      if (farPort && bridge && farPort.features.includes("bpdu-guard")) {
        add("warn", "bpdu-guard-to-switch", `${parent.title} port ${link.port} has BPDU guard, but ${device.title} is a switch: the port shuts itself the moment ${device.title} sends a BPDU.`, device.path, parent.path);
      } else if (farPort && bridge && farPort.features.includes("portfast") && farPort.mode !== "trunk") {
        add("info", "portfast-to-switch", `${parent.title} port ${link.port} is a PortFast edge port, but ${device.title} is a switch; edge ports are for end devices.`, device.path, parent.path);
      }

      // VLANs: the two ends of the cable have to agree on access or trunk, and on which VLANs.
      issues.push(...linkVlanIssues(link));

      // A bundle: both ends name a port channel, and the link lands on one member of each.
      const farCh = channelOf(parent.portChannels, link.port);
      const nearCh = channelOf(device.portChannels, link.localPort);
      if (farCh && nearCh) {
        // Both ends bundled: the link is every member, so each is taken at both ends.
        for (const p of farCh.ports) if (p !== link.port) claimPort(parent.path, p, { title: `${device.title} (Po${farCh.id})`, path: device.path });
        for (const p of nearCh.ports) if (p !== link.localPort) claimPort(device.path, p, { title: `the uplink to ${parent.title} (Po${nearCh.id})`, path: device.path });
        const why = bundleVerdict(nearCh, farCh);
        if (why) add("error", "channel-wont-form", `The bundle between ${device.title} (Po${nearCh.id}) and ${parent.title} (Po${farCh.id}) won't form: ${why}.`, device.path, parent.path);
        if (nearCh.ports.length !== farCh.ports.length) {
          add(
            "warn",
            "channel-size-mismatch",
            `${device.title}'s Po${nearCh.id} has ${nearCh.ports.length} ports but ${parent.title}'s Po${farCh.id} has ${farCh.ports.length}, so some members have nothing at the other end.`,
            device.path,
            parent.path
          );
        }
      } else if (farCh && link.localPort !== null) {
        add("warn", "channel-one-sided", `${parent.title} bundles its link to ${device.title} as Po${farCh.id}, but ${device.title} port ${link.localPort} is a plain port.${farCh.protocol === "static" ? " A static bundle facing plain ports can loop or drop traffic." : ""}`, device.path, parent.path);
      } else if (nearCh && link.port !== null) {
        add("warn", "channel-one-sided", `${device.title} bundles its uplink as Po${nearCh.id}, but ${parent.title} port ${link.port} is a plain port.${nearCh.protocol === "static" ? " A static bundle facing plain ports can loop or drop traffic." : ""}`, device.path, parent.path);
      }

      if (link.localPort !== null) {
        if (link.localPort < 1 || (device.ports !== null && link.localPort > device.ports)) {
          add(
            "warn",
            "local-port-out-of-range",
            `${device.title} uses its own port ${link.localPort} for the link to ${parent.title}, but it has ${device.ports ?? "an unknown number of"} ports.`,
            device.path
          );
        }
        claimPort(device.path, link.localPort, { title: `the uplink to ${parent.title}`, path: device.path });
      }
    } else if (!link.detached && link.cutParent === null && !hostsOthers(device.type, opts.types) && device.status === "active") {
      add("info", "no-uplink", `${device.title} has no uplink, so the diagram can only draw it on its own.`, device.path);
    }
    if (link.localPort !== null && device.uplink === null) {
      add("warn", "local-port-without-uplink", `${device.title} records its own port ${link.localPort} as used by a link, but names no uplink.`, device.path, null, {
        kind: "clear-local-port",
        path: device.path,
        label: `Clear port ${link.localPort}`,
      });
    }
    if (!opts.types.some((t) => t.id === device.type)) {
      add("warn", "unknown-type", `${device.title} has device type "${device.type}", which isn't one of the configured types.`, device.path);
    }
  }

  for (const [key, claimants] of [...portClaims].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (claimants.length < 2) continue;
    const [path, port] = key.split("#");
    const owner = net.byPath.get(path);
    add(
      "error",
      "port-conflict",
      `Port ${port} on ${owner?.title ?? path} has ${claimants.length} claims: ${claimants.map((c) => c.title).join(", ")}.`,
      claimants[0].path,
      claimants[1].path
    );
  }

  for (const device of devices) {
    if (device.status !== "active") continue;
    const addressed = device.ifaces.some((i) => i.ip !== null);
    // An unmanaged switch has no address to record — it is invisible on the network by design —
    // so "neither an address nor a MAC" is not a gap for it. `managed: null` (nobody has said)
    // still counts as a gap: it might be a managed switch nobody has written up.
    if (!addressed && device.managed === false) continue;
    if (!addressed && device.ifaces.every((i) => i.mac === null)) {
      add("info", "no-address", `${device.title} has neither an address nor a MAC recorded.`, device.path);
    } else if (addressed && device.ifaces.every((i) => i.mac === null)) {
      add("info", "no-mac", `${device.title} has no MAC, so no DHCP reservation can be exported for it.`, device.path);
    }
  }

  // A port described in the hardware or config blocks that the device does not have.
  for (const device of devices) {
    if (device.ports === null) continue;
    const beyond = [
      ...new Set([
        ...device.portGroups.flatMap((g) => g.ports),
        ...device.portConfig.map((c) => c.port),
        ...device.portChannels.flatMap((c) => c.ports),
      ]),
    ]
      .filter((p) => p < 1 || p > (device.ports as number))
      .sort((a, b) => a - b);
    if (beyond.length === 0) continue;
    add(
      "warn",
      "port-described-not-present",
      `${device.title} describes port${beyond.length === 1 ? "" : "s"} ${beyond.join(", ")}, but has ${device.ports} ports.`,
      device.path
    );
  }

  // An unmanaged switch cannot tag a frame, so a VLAN written on its ports is a plan that cannot
  // work — worth saying while it is still a plan. Only when the note actually says "unmanaged":
  // silence is not the same claim.
  for (const device of devices) {
    if (device.managed !== false || !isManageable(device.type, opts.types)) continue;
    const tagged = device.portConfig.filter((p) => p.mode === "trunk" || p.vlan !== null);
    if (tagged.length === 0) continue;
    add(
      "warn",
      "unmanaged-switch-vlans",
      `${device.title} is unmanaged, so it cannot tag a frame, but ${tagged.length} of its ports ${
        tagged.length === 1 ? "is" : "are"
      } configured with a VLAN.`,
      device.path
    );
  }

  // ── Port channels, port protocols and spanning tree ────────────────────────
  for (const device of devices) {
    const seen = new Map<number, number>();
    for (const ch of device.portChannels) {
      for (const p of ch.ports) {
        const other = seen.get(p);
        if (other !== undefined) add("error", "port-in-two-channels", `${device.title} port ${p} is in both Po${other} and Po${ch.id}.`, device.path);
        else seen.set(p, ch.id);
      }
      const members = ch.ports.map((p) => resolvePort(device, p));
      if (new Set(members.map((m) => `${m.speeds.join(",")}|${m.medium ?? ""}`)).size > 1) {
        add("warn", "channel-mixed-hardware", `${device.title}'s Po${ch.id} mixes ports of different speeds or media; the ports in a bundle have to be alike.`, device.path);
      }
      if (new Set(members.map((m) => `${m.mode ?? ""}|${m.vlan ?? ""}|${m.allowed.join(",")}`)).size > 1) {
        add("warn", "channel-mixed-config", `${device.title}'s Po${ch.id} has ports set up differently (access or trunk, or VLANs); a switch suspends the ones that don't match.`, device.path);
      }
      if (ch.protocol && ch.mode && !MODES[ch.protocol].includes(ch.mode)) {
        add("warn", "channel-mode-protocol", `${device.title}'s Po${ch.id} says ${ch.protocol.toUpperCase()} with mode ${ch.mode}, which belongs to another protocol.`, device.path);
      }
      if (ch.ports.length === 1) add("info", "channel-single", `${device.title}'s Po${ch.id} has a single port, so it carries no more than that port does.`, device.path);
      if (ch.protocol === "lacp" && ch.ports.length > 8) add("info", "channel-over-eight", `${device.title}'s Po${ch.id} has ${ch.ports.length} ports; LACP uses at most 8 at once and holds the rest in standby.`, device.path);
    }
    for (const c of device.portConfig) {
      if (c.voiceVlan !== null && !net.segments.some((s) => s.vlanId === c.voiceVlan)) {
        add("warn", "unknown-voice-vlan", `${device.title} port ${c.port} has voice VLAN ${c.voiceVlan}, which has no segment note.`, device.path);
      }
    }
  }

  // Spanning tree: which switch becomes root bridge, from the priorities and MACs recorded.
  const bridges = devices.filter((d) => d.status === "active" && (d.stp.mode !== null || d.stp.priority !== null));
  for (const d of bridges) {
    if (d.stp.priority !== null && !validPriority(d.stp.priority)) {
      add("warn", "stp-priority-invalid", `${d.title}'s bridge priority ${d.stp.priority} isn't valid: it must be a multiple of 4096 from 0 to 61440.`, d.path);
    }
  }
  if (bridges.length >= 2) {
    const parentOf = new Map(links.filter((l) => l.parent).map((l) => [l.device.path, l.parent!.path]));
    const depth = (path: string): number => {
      let n = 0;
      for (let p = parentOf.get(path); p && n < 64; p = parentOf.get(p)) n++;
      return n;
    };
    const candidates = bridges.map((d) => ({
      path: d.path,
      title: d.title,
      priority: d.stp.priority ?? DEFAULT_PRIORITY,
      mac: d.ifaces.find((i) => i.mac)?.mac ?? null,
      depth: depth(d.path),
    }));
    const root = electRoot(candidates);
    const top = Math.min(...candidates.map((c) => c.depth));
    const cores = candidates.filter((c) => c.depth === top);
    if (!root) {
      const low = Math.min(...candidates.map((c) => c.priority));
      const tied = candidates.filter((c) => c.priority === low).map((c) => c.title);
      add("info", "stp-root-unclear", `${tied.join(" and ")} share the lowest bridge priority (${low}) and not every MAC is recorded, so which becomes root bridge can't be told. Give the one you want a lower priority.`, bridges[0].path);
    } else if (cores.length === 1 && root.path !== cores[0].path) {
      add(
        "warn",
        "stp-root-not-core",
        `Spanning tree would make ${root.title} the root bridge (priority ${root.priority}), not ${cores[0].title}, which is nearest the gateway. Give ${cores[0].title} a lower priority, such as 4096.`,
        cores[0].path,
        root.path
      );
    }
    const modes = new Set(bridges.map((d) => d.stp.mode).filter((m) => m !== null));
    if (modes.size > 1) {
      add("info", "stp-mixed-modes", `The switches run different spanning-tree modes (${[...modes].join(", ")}); they interoperate, but links between different modes fall back to the slower behaviour.`, bridges[0].path);
    }
  }

  // ── VLANs end to end, gateway redundancy, routing ──────────────────────────
  const groups = fhrpGroups(net, devices);
  issues.push(...vlanPathIssues(net, devices, groups, opts.types));
  issues.push(...undefinedVlanIssues(net, devices));
  issues.push(...fhrpIssues(net, groups, devices));
  issues.push(...routingIssues(net, analyse(net), groups));

  // ── PoE ────────────────────────────────────────────────────────────────────
  //
  // A budget overrun is an `error` rather than a warning: it is not a documentation disagreement
  // but a statement that the switch is being asked for power it does not have, and the real-world
  // consequence is a device that silently never comes up.
  for (const supply of poeSupplies(net, opts.includeRetired)) {
    if (supply.overBudget) {
      add(
        "error",
        "poe-over-budget",
        `${supply.pse.title} is asked for ${formatWatts(supply.allocated)} of PoE against a ${formatWatts(supply.budget)} budget — ${formatWatts(
          supply.allocated - supply.budget
        )} over.`,
        supply.pse.path
      );
    }
    for (const load of supply.loads) {
      if (load.onNonPoePort) {
        add(
          "error",
          "poe-on-dead-port",
          `${load.device.title} is powered over Ethernet but lands on ${supply.pse.title} port ${load.port}, which supplies no power.`,
          load.device.path,
          supply.pse.path
        );
      }
      if (load.overPortLimit) {
        add(
          "warn",
          "poe-over-port-limit",
          `${load.device.title} wants ${formatWatts(load.draw.watts)} on one port, above ${supply.pse.title}'s ${formatWatts(
            supply.pse.power.poeMaxPerPort
          )} per-port limit.`,
          load.device.path,
          supply.pse.path
        );
      }
      if (load.draw.watts === null) {
        add(
          "info",
          "poe-draw-unrecorded",
          `${load.device.title} takes PoE from ${supply.pse.title} but no class or wattage is recorded, so the budget figure is an understatement.`,
          load.device.path
        );
      }
    }
  }

  // A rule naming a segment that doesn't exist says nothing about any segment that does.
  for (const { from, name } of unknownTargets(net)) {
    add("warn", "rule-unknown-target", `${segmentLabel(from)}'s rules name "${name}", which is no segment here.`, from.path, null, from.path ? {
      kind: "drop-rule",
      path: from.path,
      name,
      label: `Take "${name}" out of the rules`,
    } : null);
  }

  // Cables and patch panels: shared panel ports, a label on two cables, a panel with no note.
  for (const r of runIssues(net)) {
    const d = net.byPath.get(r.path);
    if (!opts.includeRetired && d?.status === "retired") continue;
    const panel = r.code === "patch-unknown" ? net.byPath.get(r.path)?.patch ?? null : null;
    add(r.severity, r.code, r.message, r.path, r.otherPath, panel ? { kind: "new-device", title: panel, type: "patch-panel", ip: "", prefix: null, label: `Add a note for ${panel}` } : null);
  }

  // Unclaimed gateways come last: useful, but never urgent. A virtual (HSRP/VRRP) address is held by its group.
  const virtual = virtualAddresses(groups);
  for (const segment of net.segments) {
    const gateway = segment.gateway === null ? null : ipToInt(segment.gateway);
    if (gateway === null || virtual.has(segment.gateway as string)) continue;
    const held = net.placements.some((p) => p.ipInt === gateway && p.segment !== null && segmentKey(p.segment) === segmentKey(segment));
    if (!held) {
      add("info", "gateway-undocumented", `Nothing documents ${segment.gateway}, the gateway of ${segmentLabel(segment)}.`, segment.path, null, {
        kind: "new-device",
        title: `${segment.title} gateway`,
        type: "router",
        ip: segment.gateway as string,
        prefix: segment.cidr?.prefix ?? null,
        label: `Add a note for ${segment.gateway}`,
      });
    }
  }

  return issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
}

export function countBySeverity(issues: Issue[]): { error: number; warn: number; info: number } {
  return {
    error: issues.filter((i) => i.severity === "error").length,
    warn: issues.filter((i) => i.severity === "warn").length,
    info: issues.filter((i) => i.severity === "info").length,
  };
}
