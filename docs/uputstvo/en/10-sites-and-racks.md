# 10. Sites and racks

The **Infrastructure → Sites & racks** menu is for documenting physical equipment: where it is, in
which rack and at which position, and how ports are connected with cables. Monitored devices can be
placed in a rack, and then their state is shown next to them.

Changes require the “Managing network devices” permission; other users of the tenant can view.

## Hierarchy

```
Site (a facility, a building)
 └─ Room (server room, rack cabinet in a hallway, small cabinet in an office)
     └─ Rack
         └─ Devices at U positions
```

- **Site:** name, address, notes.
- **Room:** name, floor, notes. It can be moved to another site, together with all its racks and
  devices.
- **Rack:** name, height (U), notes. It can be moved to another room, together with its devices and
  cables.

On the start page of the module, search looks through sites and rooms.

## Devices in a rack

In the room view, **Add to rack** offers three sources:

| Source | What it is |
|---|---|
| **From monitoring** | A server, network device, UPS or NAS that is already monitored; the list is grouped by kind, with search by name and IP address |
| **Passive equipment** | Patch panels, fiber panels, shelves, blank panels, organizers, power |
| **Other model** | Any model from the library (servers and storage, computers, video surveillance…) that is not monitored |

Device fields: model, name, serial number, notes, and the options:
- **Linked to monitoring** — the link to a monitored device; a port in the rack then shows its state
  from SNMP (active/inactive, speed)
- **Linked to** — a logical link, e.g. a disk expansion → NAS. It is not a cable and is not part of
  patching. An item that is not itself linked to monitoring takes over the status lamp of the main
  item (the expansion lights up in the same color as the NAS).
- **Network ports (manual)** — for servers, NAS devices and others without ports in the model (e.g.
  `eno1`, `iLO`). For monitored servers, ports are also added automatically, from the server's
  network cards.

Devices are **dragged with the mouse** to another U position, and between racks. Clicking a device
shows its details and actions: **Edit**, **Remove from rack**, **Delete**.

The look of the front panel (port layout) comes from the device model library. New models are added
by the superadmin (chapter 11).

## Patching (cables)

The **Logical view** (button in the room view) shows all devices of the room as port strips. Cables
are connected there. The “Back to racks” button returns to the normal view.

Clicking a port opens the **Selected port**:
- data from SNMP (port type, speed, SNMP name, description), if the device is linked to monitoring
- the port **Module** and **Label**
- the cable on the front side (patch cable) and, for patch panels, on the rear side (installation)
- **Trace** — the whole signal path through patch panels, to the end device

**New cable:**
1. Choose the side of the port (front or rear).
2. Choose the other end: the room (cables can also go between rooms of the same site), the device and
   the port.
3. Enter the cable type (Cat5e, Cat6, Cat6a, Cat7, OM3, OM4, OS2, DAC, AOC, Console, Other), the
   color, the length, the cable label (e.g. `P-014`) and notes.

A cable is unplugged from the port details (“Unplug the cable?”). The icon next to the cable goes to
the other end.

Cables are connected one at a time. Bulk connecting intentionally does not exist, to avoid mistakes.

Only devices with a model that has ports, or with manually added ports, take part in patching.
