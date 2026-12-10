import { Notice } from "obsidian";
import { Fix } from "./types";
import { ViewContext } from "./viewContext";

/** Makes the change a Fix describes, through the store, so it lands in the change log like any edit. */
export async function applyFix(ctx: ViewContext, fix: Fix): Promise<void> {
  const { store, net } = ctx;
  switch (fix.kind) {
    case "address": {
      const d = net.byPath.get(fix.path);
      if (d) await store.setAddress(d, fix.cidr);
      break;
    }
    case "assign": {
      const d = net.byPath.get(fix.path);
      if (d) await store.setAssignment(d, fix.assign);
      break;
    }
    case "clear-local-port": {
      const d = net.byPath.get(fix.path);
      if (d) await store.setUplink(d, d.uplinkPath ?? d.uplink, d.uplinkPort, null);
      break;
    }
    case "drop-rule": {
      const s = net.segments.find((x) => x.path === fix.path);
      if (!s) break;
      const same = (n: string) => n.trim().toLowerCase() === fix.name.trim().toLowerCase();
      await store.setRules(s, { allow: s.allow.filter((n) => !same(n)), deny: s.deny.filter((n) => !same(n)) });
      break;
    }
    case "new-device":
      await store.createDevice({
        title: fix.title,
        type: fix.type,
        status: "active",
        ip: fix.ip,
        prefix: fix.prefix,
        mac: "",
        vlan: null,
        assign: fix.ip ? "static" : "",
        uplink: null,
        uplinkPort: null,
        localPort: null,
        ports: null,
        managed: null,
        location: "",
      }, ctx.net.site);
      break;
  }
  new Notice(`Done: ${fix.label}.`);
  store.invalidate();
  ctx.refresh();
}
