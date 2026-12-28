# Brewin LAN

Document your network in Obsidian, and have it checked for you. Each device and each VLAN is a note.
From those, the plugin draws the diagram, finds mistakes and writes your DHCP and DNS config.

It never touches the network: no scanning, no logging in to anything.

---

## At a glance

**See it**
- [**A topology diagram**](#the-diagram) drawn from your notes.
- [**Device profiles**](#devices-and-ports) with a port map.
- [**An address map**](#addresses) with the next free address.
- [**Several networks**](#several-networks), linked: home, a lab, an office.

**Check it**
- [**Health checks**](#health-checks), with one-tap fixes where there's a clear one.
- [**Planning**](#planning): design a network before you build it.
- [**Rules**](#rules): what may talk to what.
- [**Power and PoE**](#power-and-poe): whether a switch can feed what's on it, and the running cost.

**Go deeper**
- [**Switching**](#switching): port channels, spanning tree and per-port protocols.
- [**Routing**](#routing): static, OSPF, EIGRP and BGP, with HSRP, VRRP and GLBP.
- [**A subnet calculator**](#the-subnet-calculator) for IPv4 and IPv6.

**Get things in and out**
- [**Import**](#import-and-export) a lease list or scan.
- [**Export**](#import-and-export) dnsmasq, hosts, tables and diagrams.
- [**Customer reports**](#customer-reports): one printable document of a network, for a customer.
- [**Search, bulk edits, a change log and undo**](#finding-and-changing-things).

## Installing

In Obsidian, go to *Settings → Community plugins → Browse*, search for **Brewin LAN**, then install and
enable it.

To install by hand, copy `main.js`, `manifest.json` and `styles.css` from the latest release into
`<vault>/.obsidian/plugins/brewin-lan/`.

## Getting started

1. Open it from the network icon in the ribbon.
2. Press ＋ to add a VLAN or subnet, then your router.
3. Add each other device, saying what it plugs into. Or import your router's client list.
4. Look at the **Health** tab for what's missing or doesn't add up.

---

## Features in more detail

Each section says what the feature is for. Open **More** for the details.

### The diagram

The internet, your router, switches and everything on them, laid out as a tree. Colour is the VLAN, and the
tag on each link is the port.

<details><summary>More</summary>

- A second layout puts one band per VLAN.
- **Show only what's around it**, in a device's ⋯ menu, shows one device, its uplinks and what plugs into it.
- Save it as an SVG or a PNG.
- On a phone, pinch to zoom.

</details>

### Devices and ports

A device's profile has its addresses, VLAN, uplink and services. Anything with ports has a map showing
what's plugged in where.

<details><summary>More</summary>

- Tap a port to set its connector, standard, speeds and PoE from lists: RJ45 to OSFP, 10BASE5 to 800G.
  Anything else can be typed.
- The cable is checked too: optical into electrical, no speed in common, or a fast port on a slower one.
- A link can carry its cable label and the **patch panel** port it runs through:
  `Laptop :1 ─ C-014 ─ Patch A :7 ─ SW1 :3`.

</details>

### Addresses

Every address in a subnet: device, gateway, pool, reserved or free. Tap a free one to put a device on it.

### Several networks

Each network is a folder with its own devices, diagram and checks. The network's name at the top switches
between them, or opens one in its own tab.

<details><summary>More</summary>

- The devices folder's parent, such as `Network/`, is the main network. `Network/Lab/Devices/` makes another
  called *Lab*.
- A device can uplink into another network. Both diagrams show the far end as a dashed stub you can tap.
- **All networks** draws a box for each and a line for each link.
- Checks and search cover every network, including overlapping subnets and a MAC address in two networks.

</details>

### Health checks

Finds what can't be right, what disagrees and what isn't written down yet.

<details><summary>More</summary>

- **Errors:** things that can't both be true, such as a duplicate address or two devices on one port.
- **Warnings:** notes that disagree, such as a static address inside the DHCP pool.
- **Gaps:** what isn't recorded, and what that costs you.

Where one change settles it, there's a button for it, such as *Move Telly to 192.168.0.254*. The full list is
under [What's checked](#whats-checked).

</details>

### Planning

Mark devices `planned` and design freely. The Health tab then says whether the design would work, and what
the plan adds or fixes.

<details><summary>More</summary>

- Switch between **With the plan** and **As built**, and group problems by severity or by layer.
- **Trace traffic** follows the routing from one VLAN to another, or to the internet, hop by hop and back.

</details>

### Rules

A grid of every VLAN against every other, and the internet. Tap a cell for allowed, blocked or not decided.

<details><summary>More</summary>

It's written to the VLAN's note as `allow:` and `deny:`. Copy it as words or a table to set your firewall
from.

</details>

### Power and PoE

Whether a switch can supply everything on it, and what it all costs to run.

<details><summary>More</summary>

- A PoE budget is counted at the switch, not the device, because some power is lost in the cable:

| Class | Standard | Switch sets aside | Device gets |
| --- | --- | --- | --- |
| 1 / 2 / 3 | 802.3af · PoE | 4 / 7 / 15.4 W | 3.84 / 6.49 / 12.95 W |
| 4 | 802.3at · PoE+ | 30 W | 25.5 W |
| 5 / 6 | 802.3bt Type 3 · PoE++ | 45 / 60 W | 40 / 51 W |
| 7 / 8 | 802.3bt Type 4 · PoE++ | 75 / 90 W | 62 / 71.3 W |

- **Log reading** saves a meter reading, with the date, and adds a line under `## Power log` in the note.
- Every figure says where it came from: measured, datasheet, estimate or PoE class.
- A device with no figure is named, never counted as zero.

</details>

### Switching

Port channels, spanning tree and the protocols on each port.

<details><summary>More</summary>

- **Port channels:** LACP, PAgP or static. The diagram labels a bundle `9-10⇄1-2`.
- **Spanning tree:** mode and bridge priority for each switch.
- **On a port:** mode, VLAN, voice VLAN, shut down, and PortFast, BPDU guard/filter, root/loop guard, LLDP,
  CDP, 802.1X, MAB, port security, DHCP snooping and ARP inspection trust, IP source guard, storm control,
  UDLD, EEE, jumbo frames, flow control and QoS trust.

</details>

### Routing

Record a router's routes and protocols, and see the routing table it would end up with.

<details><summary>More</summary>

- On routers, firewalls and L3 switches, the **Routing** chip edits static routes, OSPF, EIGRP and BGP. The
  **Gateway redundancy** chip edits HSRP, VRRP and GLBP groups.
- The table reads like a Cisco one: `O 10.0.30.0/24 [110/2] via 10.0.12.2`. It also shows which neighbours
  would come up, and why any wouldn't.
- **Simplified:** only hop count is used as a metric, and BGP compares only AS-path length. iBGP is treated
  as next-hop-self. OSPF area types, route maps and IPv6 are left out.
- A router with no routing written down isn't simulated.

</details>

### The subnet calculator

Type `192.168.1.77/26`, `10.1.0.0 255.255.0.0` or `2001:db8::1/48` and it answers as you type.

<details><summary>More</summary>

- Network, mask, wildcard, broadcast, host range and count, kind of address, reverse DNS zone, and binary or
  full IPv6 form. Tap a value to copy it.
- Split a subnet, find the smallest one for so many hosts, or see which of your VLANs holds an address.

</details>

### Import and export

Paste in what your router or a scan knows. Copy out config that matches your notes.

<details><summary>More</summary>

- **Import:** DHCP leases (dnsmasq, ISC dhcpd), nmap output, or a router's client table. Devices you already
  have are matched by MAC, then by address. You choose which new ones become notes.
- **Export:** dnsmasq reservations and `host-record` lines, `/etc/hosts`, a Markdown table, CSV and a cable
  schedule. Each says what it left out, and why.

</details>

### Customer reports

Make a document of a network to hand to the person it belongs to, as a note you can export to PDF.

<details><summary>More</summary>

- **Report tab → Make report** writes `Network Report.md` in the network's folder, replacing the last one, and
  opens it. **Make report and export to PDF** then opens Obsidian's own Export to PDF (computers only: on a
  phone, make the report and export it on a computer).
- **What's in it:** a cover, a summary, the diagram in print colours, the address plan, devices with make, model,
  serial, firmware and warranty, addresses and what each plugs into, a port map for each switch, the cable
  schedule, routing and gateway redundancy, DHCP reservations and DNS names, PoE budgets, optional findings with
  their suggested fixes, what changed since the last report, and a document-control table of revisions. Each
  section has a tick; one with nothing in it is left out. Big sections start a new page.
- **The customer** (name, site address, contact, internet provider, circuit ID, support hours) is kept as
  properties on the network's own note, so it moves with the folder. Your business name, logo, prepared-by line and
  footer are under *Settings → Customer reports*.
- **Each report is a new revision:** r1, r2 and so on, recorded in the network's note under `reports:`. Add a line on
  what changed and it appears in the document-control table.
- **Credentials are never printed.** A property whose name looks like one (`password`, `secret`, `psk`, `token`,
  `api key`) is left out, and the Health tab asks for it to be moved to a password manager.
- **Customer data and backups:** a report holds a customer's addresses and devices. Keep customers in a vault of
  their own (one folder each) rather than one that is synced or pushed somewhere public.

</details>

### Finding and changing things

<details><summary>More</summary>

- **Search:** names, addresses, MACs typed any way, services, places, cable labels, VLANs and free addresses.
- **Bulk edit:** tick devices in the Devices tab and change their VLAN, uplink or status together.
- **Change log:** changes made here to an address, VLAN, uplink, cable, status, type, MAC or assignment are
  dated in the note's `changes:` list.
- **Undo** takes back the last change, unless you've edited the note by hand since.

</details>

---

## Settings

- **General:** where the notes are (tags, folders, hub note), the diagram, and device types (name, icon,
  whether things plug into it).
- **Features**, each with a switch: health checks, power and PoE (with your unit rate), rules, exports (with
  the local domain), import, the change log, the subnet calculator. Switching one off changes no notes.

---

## Reference

### What's in a device note

A note tagged `Network/Device`, or one in the devices folder (`Network/Devices` by default) with an `ip`,
`mac` or `device`.

<details><summary>More</summary>

```yaml
---
tags: [Network/Device]
device: l2-switch       # the type
managed: true           # switches: an unmanaged one can't carry a VLAN
status: active          # active | planned | offline | retired
ip: 192.168.0.42/24     # or a list
mac: 02:ab:cd:12:34:56
vlan: 20                # optional; otherwise matched by address
assign: static          # static | dhcp | reserved
uplink: "[[SW1]]"       # what it plugs into
uplink_port: 3          # the port there
local_port: 1           # the port here
cable: C-014
patch: "[[Patch A]]"
patch_port: 7
ports: 8                # for anything others plug into
poe_ports: [1, 2, 3]
hostname: homepi
location: Office
make: Zyxel             # make, model, serial, firmware and warranty are for inventories and reports
model: XGS1250-12
serial: S212345678
firmware: V1.00
warranty: 2028-03-31
---
```

- **Types:** `router`, `firewall`, `l2-switch`, `l3-switch`, `ap`, `extender`, `server`, `nas`, `sbc`, `vm`,
  `desktop`, `laptop`, `phone`, `tablet`, `tv`, `console`, `printer`, `camera`, `iot`, `patch-panel`, `other`.
  Common names such as "managed switch" are understood.
- **Several interfaces:** use an `interfaces:` list.
- **Hand-written notes are fine:** `192.168.0.42 /24 (wlan0, LAN, static)` is read as written.
- **An uplink in another network** carries its path: `"[[Lab/Devices/Router|Router]]"`.

</details>

### What's in a VLAN note

A note tagged `Network/VLAN`, in `Network/Segments` by default.

<details><summary>More</summary>

| Property | Holds |
| --- | --- |
| `vlan` | the VLAN id; leave it out for an untagged subnet |
| `cidr`, `gateway` | the subnet and its gateway |
| `dhcp_range`, `reserved` | the pool, and addresses kept back |
| `colour`, `purpose` | how it's drawn, what it's for |
| `allow`, `deny` | the VLANs (and `internet`) it may or may not start a connection to |

</details>

### Ports, power and routing in a note

Each of these can be set from the device's profile instead.

<details><summary>Ports and switching</summary>

```yaml
port_groups:
  - ports: 9-10
    connector: SFP+
    standard: 10GBASE-SR
port_config:
  - port: 9
    mode: trunk
    vlan: 1
    features: [lldp, udld]
  - port: 3
    mode: access
    vlan: 20
    voice_vlan: 30
    features: [portfast, bpdu-guard]
port_channels:
  - id: 1
    ports: 9-10
    protocol: lacp
    mode: active
    label: to the access switch
stp_mode: rapid-pvst+
stp_priority: 4096
```

</details>

<details><summary>Power</summary>

```yaml
# a switch that supplies power
poe_budget: 100         # total watts it can give out
poe_max_per_port: 60
poe_standard: 802.3bt Type 3 (PoE++)
watts: 2.74             # its own draw, without the PoE it supplies
watts_max: 20

# a device that takes power
poe_class: 6            # 0–8
poe_watts: 12.4         # a real reading; beats the class
poe_powered: true       # implied by either of those
watts: 45               # mains-powered: from the datasheet
watts_estimated: 8.5    # a guess, always labelled as one
watts_measured: 31.5    # a meter reading; beats both
measured_on: 2026-10-03
```

</details>

<details><summary>Routing and gateway redundancy</summary>

```yaml
interfaces: [10.0.10.2/24, 10.0.12.1/30, 203.0.113.2/30]
routes:
  - to: 0.0.0.0/0
    via: 203.0.113.1
ospf:
  router_id: 1.1.1.1
  default_originate: true
  networks:
    - network: 10.0.10.0/24      # or 10.0.10.0 0.0.0.255, or a VLAN's name
      area: 0
      passive: true
    - network: 10.0.12.0/30
      area: 0
eigrp:
  as: 100
  networks: [10.0.0.0/8]
bgp:
  as: 65001
  networks: [10.0.0.0/16]
  neighbours:
    - ip: 203.0.113.1
      remote_as: 64500
      description: ISP
fhrp:
  - protocol: hsrp               # hsrp, vrrp or glbp
    group: 10
    vip: 10.0.10.1
    priority: 110
    preempt: true
```

</details>

### What's checked

<details><summary>More</summary>

- **Addressing:** duplicate addresses and MACs, addresses outside their subnet or inside the DHCP pool,
  overlapping subnets, reused VLAN ids.
- **Cabling:** two devices on one port, ports a device doesn't have, uplinks that loop or point at nothing,
  optical into electrical, different optics at each end, no speed in common, links slower than they could be.
- **VLANs:** trunk facing access, native VLANs or allowed lists that differ, a VLAN on an unmanaged switch,
  and every tagged device followed to its gateway, naming the port where its VLAN stops.
- **Port channels:** modes or protocols that won't form a bundle, only one end bundled, uneven or mixed
  members, a port in two channels.
- **Spanning tree and ports:** a root bridge that isn't the core switch, an invalid priority, BPDU guard or
  PortFast facing a switch, a link on a shut port, a voice VLAN nobody has described.
- **Gateway redundancy:** members that disagree on protocol, group, version or virtual address; a virtual
  address already in use or in the pool; a group of one; tied priorities; no preempt on the active router; a
  VLAN whose gateway isn't the virtual address.
- **Routing:**
  - static routes that won't install;
  - duplicate router IDs;
  - OSPF neighbours that won't form (area, timers, mask, passive), areas cut off from area 0, network
    statements matching nothing;
  - EIGRP AS mismatches;
  - BGP with the wrong AS, one side missing, no route to the peer, or a network not in the table.
- **Rules:** anything allowed that the routing can't carry there and back.
- **Power:** over budget, over a port's limit, a powered device on an unpowered port, no figure recorded.

</details>

### Commands

<details><summary>More</summary>

- **Open:** LAN · the subnet calculator · a network in a new tab · Show all networks
- **New:** device · VLAN or subnet · network · Mark this note as a device
- **Work:** Search the network · Check the network · Import devices from a scan or lease list
- **Report:** Make a network report
- Save the diagram as SVG / PNG · Undo the last edit made from the LAN views

</details>

### Network use

None. Imports read only the text you paste.

### Vault access

Devices and VLANs are found by tag anywhere in the vault, so it reads every note's properties from Obsidian's
cache. It writes only to device and VLAN notes, and to the exports and diagrams you ask for. Undoing a new
note moves it to the trash.

### Building

```bash
npm install
npm run dev      # rebuild on every change
npm run build    # type-check, then bundle
npm test
```

### Limits

IPv6 addresses are recorded and shown, but left out of the address map and checks. The calculator handles
both.

MIT licensed.
