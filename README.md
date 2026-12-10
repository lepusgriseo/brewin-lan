# Brewin LAN

An Obsidian plugin that treats your home network as notes: one per device, one per VLAN or subnet.
It reads their frontmatter and draws the topology, checks the addressing, maps the switch ports and
generates DHCP, DNS and hosts configuration from the same data.

Nothing is stored in the plugin. Every note works with it switched off.

## What it does

- **Topology diagram** built from each device's `uplink:` — internet → router → switches → leaves,
  laid out so each parent sits over the middle of its children. Icons are the device type, colour is
  the segment, and a small tag on each link is the port (bold for a trunk). A second layout puts one
  band per VLAN with the uplinks still drawn, so the crossings show what sits where.
- **Device profiles** — interfaces, segment, assignment, MAC, uplink, services, and for anything with
  ports a **port map** whose occupancy is derived from which devices claim which port, never stored
  twice. Two devices on one port is therefore detectable rather than invisible.
- **Ports as hardware.** Each port has a presentation (electrical or optical), a connector, capable
  speeds and PoE, written in ranges the way a switch is actually specified — `ports: 1-8, speeds:
  10/100/1000, connector: RJ45`. Tap a port to edit it. The payoff is that the *cable* can be
  checked: optical into electrical is an error no cable fixes, two ports with no speed in common
  will not come up, and a 2.5G switch on a gigabit port is reported as a gigabit link — the thing
  people are surprised by. Copper is assumed to fall back down the BASE-T ladder; an optic is taken
  at its word, because a 10G SFP+ will not talk to a 1G one.
- **Address map** per segment: every address tagged device / gateway / pool / reserved / free, with
  usage figures and the next free static address. Tap a free one to create a device on it.
- **Health checks** (an unmanaged switch is never a gap for having no address — it has none to
  record; one whose `managed:` nobody has written down still is), split by how much they matter: *errors* are things that cannot both be true (a
  duplicate address or MAC, an address outside its segment, two claims on one port — including a
  switch's own uplink port — a reused VLAN id, an uplink loop, a link joining optical to electrical
  or two ports with no speed in common); *warnings* are the documentation arguing with itself (a
  static address inside the DHCP pool, an uplink pointing at nothing, overlapping subnets, a VLAN
  configured on a switch marked unmanaged, a port described that the device does not have); *gaps*
  are what is simply not written down yet, and what that costs you — including a link quietly
  running slower than either end could.
  Where one change settles an issue, it's offered as a button named for the change — *Reserve
  192.168.0.80 for cc:…* for a static address in the pool, *Move Telly to 192.168.0.254*, *Use /24*,
  *Add a note for 10.0.0.254* — so fixing it is one tap, not a trip into YAML.
- **Rules** — what may talk to what: a row per segment, a column per segment and the internet. Tap a
  cell for not decided → allowed → blocked; it's written to the segment note as `allow:` / `deny:`,
  and copies out in words or as a table to set the firewall from.
- **Physical runs** — a link can carry its cable label and the patch panel and port it runs through,
  so a run reads `Laptop :1 ─ C-014 ─ Patch A :7 ─ SW1 :3`. Patch panels are a device type of their
  own, off the diagram; the Devices tab shows each one's ports and what's on them.
- **Exports** — dnsmasq reservations, dnsmasq `host-record` (forward *and* reverse), `/etc/hosts`,
  a Markdown table, CSV, and the cable schedule. Each says what it left out and why, because a
  silently missing reservation is how a "static" address quietly moves one day. The diagram saves
  as an SVG or a PNG, as laid out, with the theme's colours resolved so it reads the same anywhere.
- **Import** — paste a DHCP lease list (dnsmasq, ISC dhcpd), nmap output (normal or grepable) or a
  router's client table; hosts already documented are matched by MAC, then address, and the new
  ones are proposed as notes with a name, a guessed type and the right prefix.
- **Search** — one box for names, hostnames, addresses, MACs typed any way, services, locations,
  cable labels, segments by name, CIDR or VLAN id, and addresses nobody holds (which says where
  they're free, and offers a device there).
- **A change log per device** — every change made here to an address, VLAN, uplink, cable, status,
  type, MAC or assignment is a dated line in the note's `changes:` list; the profile shows the
  latest five. **Undo** takes back the last change (a window's Save or a bulk move counts as one),
  but never over a note you've edited by hand since.
- **Bulk edit** — tick devices in the Devices tab and move them to a segment (each gets its own new
  address where the old one doesn't fit), onto another uplink, or to a status.
- **Subnet calculator** — IPv4 and IPv6. Type `192.168.1.77/26`, `10.1.0.0 255.255.0.0`, a Cisco
  wildcard (`0.0.255.255`) or `2001:db8::1/48` and it answers as you type: network, mask and
  wildcard, broadcast, first and last host, usable hosts (a /31 link keeps both, RFC 3021), what kind
  of address it is (private, CGNAT, link-local, ULA, documentation…), the reverse DNS zone, IPv6
  written short and in full, and how many /64s an IPv6 prefix holds. IPv4 shows the address and mask
  in binary with the prefix marked. It splits a subnet into equal smaller ones, works out the
  smallest subnet for so many hosts, and says which of your VLANs an address falls in; your subnets
  are one tap away. Tap any value to copy it. It only reads.
- **Several networks, linked** — a home network, a lab, a parents' house, an office: each is a
  folder with its own `Devices` and `Segments`, its own diagram, addresses and checks. The network
  picker at the left of the toolbar switches between them, opens one in a tab of its own (to look at
  two side by side), or starts a new one. A device uplinks into another network with a link that
  carries the path — `uplink: "[[Lab/Devices/Router|Router]]"`, picked under *Other networks* in the
  device window — and both diagrams show the far end as a dashed stub you tap to go there. *All
  networks* draws a box per network and a line per link (cards on a phone). Health also checks
  across linked networks: overlapping subnets (they can't be routed between without NAT) and a MAC
  that turns up in two networks. Search covers every network, and the calculator says which
  network's VLAN holds an address.
- **On a phone** — pinch and fit, and a device's *neighbourhood*: its uplinks to the top of the tree
  and what plugs into it, nothing else. The New device window offers the uplinks on the chosen
  segment first, each with its free ports as chips.

It never touches the network: no scanning, no SSH, no calls out (the import reads a scan *you* paste).
It is a documentation tool that happens to be able to check its own documentation.

## The notes it reads

A device is any note tagged `Network/Device` (anywhere in the vault — the tag is the marker, the
folder is only where new ones are created). A note inside the devices folder also counts if it
carries an `ip`, `mac` or `device` field.

**Networks are folders.** The devices folder's parent (say `Network/`) holds the main network,
named after the hub note. Any folder in it with its own folder named like the devices or segments
folder is another network: `Network/Lab/Devices/…` makes *Lab*, whose notes point `up:` at
`Network/Lab/Lab.md`. A note belongs to the nearest network folder above it; a tagged note filed
elsewhere belongs to the main one. Because it's folders, every device that syncs the vault sees the
same networks. An uplink is looked for in the device's own network first and then in the others; one
written with a path only ever means that note.

```yaml
---
tags: [Network/Device]
device: l2-switch       # picks the icon, and whether things can plug into it
managed: true           # L2/L3 switches: an unmanaged one cannot carry a VLAN
status: active          # active | planned | offline | retired
ip: 192.168.0.42/24     # a list is fine, and so is prose after the address
mac: 02:ab:cd:12:34:56  # needed for a DHCP reservation
vlan: 20                # an explicit tag, which beats matching the address to a subnet
assign: static          # static | dhcp | reserved
uplink: "[[SW1]]"       # this is what draws the diagram
uplink_port: 3          # the far end: a port on SW1
local_port: 1           # the near end: a port on this device
cable: C-014            # the label on that cable
patch: "[[Patch A]]"    # the patch panel it runs through
patch_port: 7           # …and which of its ports
ports: 8                # for anything others plug into
poe_ports: [1, 2, 3]
hostname: homepi
location: Office
---
```

**Both ends of a link are recorded.** Knowing a cable lands on SW1's port 24 does not tell you which
of SW2's own ports it left from — and that port is occupied on SW2 either way, so a switch's uplink
port used to look free and could be handed to something else. `uplink_port` is theirs, `local_port`
is ours, and the diagram labels the link `24⇄1`.

**Device types** are `router`, `firewall`, `l2-switch`, `l3-switch`, `ap`, `extender`, `server`,
`nas`, `sbc`, `vm`, `desktop`, `laptop`, `phone`, `tablet`, `tv`, `console`, `printer`, `camera`,
`iot`, `patch-panel` and `other`, each with its own icon, and editable in settings. Written names are folded onto
them, most specific first: a plain `switch` is an `l2-switch`, "Cisco L3 switch" is an `l3-switch`,
"managed switch" and "access point" land where you would expect. `managed:` is a property rather
than a pair of types, because it is one bit of information and not a different kind of thing — and
it is three-state, since "nobody has said" must not be read as "it cannot do VLANs".

A VLAN or subnet is a note tagged `Network/VLAN`, with `vlan` (omit it for an untagged subnet —
which is what most home networks are), `cidr`, `gateway`, `dhcp_range`, `reserved`, `colour` and
`purpose`, plus `allow:` and `deny:` lists of the segments (and `internet`) it may or may not start
a connection to — written by the Rules tab, or by hand. Multi-homed devices can use an `interfaces:` list of mappings instead of the flat fields;
`port_config:` describes access and trunk ports.

**Parsing is deliberately tolerant.** These notes are written by hand and usually predate the
plugin, so an address field like

```yaml
IP:
  - 192.168.0.42 /24 (wlan0, LAN, static — router direct, was 192.168.5.20 until 2025-03-01)
```

yields the interface name, address, prefix and assignment, and keeps the rest of the sentence rather
than dropping it. Refusing to read that would mean rewriting your notes to suit the code.

**The change log** is a plain list the plugin appends to, oldest first:

```yaml
changes:
  - "2026-12-06 address: 192.168.0.70/24 → 192.168.0.72/24"
  - "2026-12-06 uplink: SW1, port 2 → SW1, port 4, our port 1"
```

## Power and PoE

Two questions off one set of numbers: **can this switch supply what is hanging off it**, and **what
does the lot cost to leave running**.

### On a switch that supplies power

```yaml
poe_budget: 100                       # total watts it can hand out — the binding constraint
poe_max_per_port: 60                  # ceiling for any one port
poe_standard: 802.3bt Type 3 (PoE++)  # displayed, never parsed for maths
watts: 2.74                           # its OWN draw, excluding the PoE it supplies
watts_max: 20
```

### On a device that takes power

```yaml
poe_class: 6        # 0–8. Gives a conservative figure with nothing measured
poe_watts: 12.4     # a real reading, which beats the class maximum
poe_powered: true   # implied anyway by either of the above
watts: 45             # mains-powered devices use this instead — from the datasheet
watts_estimated: 8.5  # no datasheet exists: labelled "an estimate" wherever it appears
watts_measured: 31.5  # a meter reading, which beats both
measured_on: 2026-10-03
```

### PSE watts vs PD watts

A PoE budget is metered **at the switch**, not at the device. An 802.3bt class 6 camera receives
51 W but reserves **60 W** of budget — the difference is lost in the cable. The budget maths always
uses the PSE-side figure, because using the device-side one invents headroom that is not there.

| Class | Standard | Reserved (PSE) | Delivered (PD) |
|---|---|---|---|
| 1 / 2 / 3 | 802.3af · PoE | 4 / 7 / 15.4 W | 3.84 / 6.49 / 12.95 W |
| 4 | 802.3at · PoE+ | 30 W | 25.5 W |
| 5 / 6 | 802.3bt Type 3 · PoE++ | 45 / 60 W | 40 / 51 W |
| 7 / 8 | 802.3bt Type 4 · PoE++ | 75 / 90 W | 62 / 71.3 W |

> The office XMG-108HP has eight ports rated 60 W against a **100 W budget**. Port capability and
> budget are different numbers, and it is the second that runs out — the Power tab says so in
> as many words.

### Logging a reading

**Log reading** on the Power tab writes the figure to `watts_measured:` (or `poe_watts:` for a
powered device), stamps `measured_on:`, and appends a dated line under a `## Power log` heading in
the note. The body is only ever appended to.

### What it refuses to do

Nothing is defaulted from the device type. A device with no wattage recorded is **named** in the
running-cost section rather than assumed to draw zero, because an invented figure would flow
straight into a yearly cost and read as a fact. Every figure carries where it came from —
*measured*, *from the datasheet*, *an estimate*, *PoE class maximum*, or *not recorded* — in that
order of precedence.

`watts_estimated:` exists because projection needs rough figures to work at all, and the only thing
worse than a guess is a guess that has stopped looking like one. The running-cost section reports
how many watts of its own total rest on estimates.

Health gains four checks: budget exceeded (`error`), a powered device on a port that supplies no
power (`error`), one device over the per-port limit (`warn`), and a PoE load with no figure at all
(`info` — it means the budget total is an understatement).

## Views, commands, settings

One view with eight tabs (topology, devices, addresses, rules, power, health, export, calculator), on the
`network` ribbon icon. One toolbar row: the tabs, ↶ to undo (only when there's something to undo),
🔍 to search, and a ＋ for a new device or VLAN, or an import. The tree / VLAN-bands switch and *save
as an image* sit with the topology's zoom buttons, and a selected device's profile has ✎ to edit it
and ◎ for its neighbourhood; each gap on the Health tab has *Edit* too, and the fix where there is
one. Ctrl/Cmd+Z in the view undoes (not while you're typing). On a phone the device list and a
device's interfaces become cards rather than tables off the right edge. Commands: *Open LAN*, *New
device*, *New VLAN or subnet*, *Import devices from a scan or lease list*, *Search the network*,
*Save the diagram as PNG / SVG*, *Undo the last edit made from the LAN views*, *Check the network* (every network),
*Open the subnet calculator*, *New network*, *Open a network in a new tab*, *Show all networks*,
and *Mark this note as a device* for a note you already keep elsewhere.

The network is read once — one pass over the vault — and kept until a device or segment note
changes; edits anywhere else no longer redraw the view, and each tab keeps its scroll position.

Settings are pages. **General:** the two marker tags, the two folders and the hub note; the layout
and spacing, whether to draw the internet, whether retired kit counts; and the device-type list —
each type an id, a label, a [Lucide](https://lucide.dev) icon name, and whether other devices can
plug into it. **Features**, each with its switch on top of its page: health checks, power and PoE
(with the unit rate), rules, exports (with the local domain), import, the change log, and the subnet
calculator. Off hides
the feature's tab, buttons, commands and checks; what it wrote stays in the notes.

## Vault access

A device or segment can live anywhere, found by its tag as well as by its folder, so Brewin LAN reads
the frontmatter of every note (from Obsidian's metadata cache) to find them. It writes only to device
and segment notes, to the export notes and diagram images you ask it for, and — when you undo
creating one — moves a note it made to the trash. Nothing leaves your device.

## Installing

In Obsidian, open *Settings → Community plugins → Browse* and search for **Brewin LAN**. Until it
is listed there, install it from this repository with [BRAT](https://github.com/TfTHacker/obsidian42-brat),
or copy `main.js`, `manifest.json` and `styles.css` from the latest release into
`<vault>/.obsidian/plugins/brewin-lan/` and enable it.

## Building

```bash
npm install
npm run dev      # watch
npm run build    # type-check, then bundle
npm test         # 140 tests
```

The addressing, layout, health, export and viewport maths are pure modules with no Obsidian imports,
which is why they can be tested at all — `src/settingsData.ts` is split from `src/settings.ts` for
exactly that reason.

## Caveats

Every folder is a setting; the defaults are `Network/Devices` and `Network/Segments`. IPv6
addresses are recorded and displayed but deliberately kept out of the address arithmetic. No support
is promised.

MIT licensed.
