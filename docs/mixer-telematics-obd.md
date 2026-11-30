# Mixer-truck telematics / OBD — owner install guide

Field Pro's Truck Telematics module is built and ready to connect. No truck
hardware is required to use Field Pro: the Dispatch Pilot board works fully
with dispatcher-entered status until a device is installed and reports. This
document is the future install path so connecting a gateway later is
plug-and-play.

## Which connector does my truck have?

Heavy mixer trucks do **not** use car OBD-II. North American heavy trucks use
SAE J1939 over CAN through a round 9-pin Deutsch connector (usually under the
dash):

| Truck era / type | Connector | Protocol |
|---|---|---|
| Older heavy trucks | 9-pin Deutsch, **black** (Type 1) | J1939 at 250 kbit/s |
| 2016+ heavy trucks | 9-pin Deutsch, **green** (Type 2) | J1939 at 500 kbit/s / CAN-FD capable |
| Older trucks | 6-pin Deutsch | J1708 / J1587 |
| Newest trucks | 14-pin RP1226 (plus the 9-pin) | J1939 |
| Medium-duty (e.g. Ford F-650/F-750, some Isuzu) | 16-pin OBD-II (J1962) | OBD-II |
| Volvo/Mack variants | 13-pin / 24 V OBD-style | J1939 |
| Trucks with factory telematics | Built-in | OEM API (ISO 15143-3 / AEMP 2.0 style) |

Stock ELM327 car adapters do **not** read heavy trucks. Use a J1939-capable
gateway (for example a Geotab GO-class device, a Nexiq interface, or an
STN-based gateway) on the 9-pin port.

J1939 facts the module is built to:

- Faults are SPN + FMI pairs.
- Useful PGNs: 61444 (EEC1, engine speed), 65262 (ET1, temperatures),
  65265 (wheel-based vehicle speed), 65253 (engine hours), 65248 (odometer).

Mixer-specific signals (drum RPM/direction/revolutions, hydraulic pressure,
water added, PTO) may not be on the truck bus. Fleets read them through
auxiliary inputs (e.g. an IOX-AUXM-style aux module) or retrofit drum
sensors. Register those as the `aux_sensor` adapter kind.

## Adapter kinds in Field Pro

| Adapter kind | Use |
|---|---|
| `j1939_gateway` | 9-pin Type 1/Type 2, RP1226 gateways |
| `obd2_light` | 16-pin medium-duty OBD-II |
| `j1708_legacy` | 6-pin J1708/J1587 |
| `oem_api` | AEMP 2.0 / OEM REST feeds via webhook (no vendor polling until an account is connected) |
| `aux_sensor` | Drum/auxiliary inputs and retrofit sensors |
| `manual` | Dispatcher-entered (the pilot default) |

## Install path (later, when hardware is in hand)

1. In Field Pro, open **Truck Telematics** → Device registry → select the
   truck, adapter kind, and connector type, enter the device serial, and
   register the device.
2. Field Pro generates a per-device API key **shown once** (stored hashed,
   never shown again). Copy it into the gateway configuration.
3. Point the gateway at the ingestion endpoint:

   ```
   POST https://<api-host>/v1/telematics/ingest
   Header: x-device-key: <device key>
   Content-Type: application/json
   ```

4. Send reports in the adapter's payload shape (examples below). Field Pro
   normalizes each payload into one canonical record (modeled on
   ISO 15143-3/AEMP core fields), keeps the raw payload for audit, dedupes
   retries on (device, timestamp, payload hash), and updates last-seen.
5. Once a device reports, the Dispatch Pilot board shows that truck's status
   with source + age. Until then the truck shows "not connected" and manual
   entry stays the source of truth. Drum events can only *suggest* load
   status changes — a dispatcher still approves every save.

## Payload examples (sample shapes)

J1939 gateway:

```json
{
  "adapterKind": "j1939_gateway",
  "payload": {
    "timestamp": "2026-12-01T07:59:00Z",
    "pgns": {
      "61444": { "engineSpeedRpm": 1450 },
      "65265": { "wheelSpeedKmh": 62 },
      "65253": { "engineHours": 8123.5 },
      "65248": { "odometerKm": 402110 }
    },
    "faults": [{ "spn": 110, "fmi": 16 }],
    "gps": { "latitude": 32.95, "longitude": -96.85 },
    "drum": { "rpm": 12, "direction": "mixing", "revolutions": 340 }
  }
}
```

OBD-II (medium-duty, Mode 01 PIDs as byte arrays):

```json
{
  "adapterKind": "obd2_light",
  "payload": {
    "timestamp": "2026-12-01T07:59:00Z",
    "pids": { "0C": [26, 248], "0D": [62], "05": [85], "2F": [200] },
    "dtcs": ["P0128"],
    "gps": { "latitude": 32.95, "longitude": -96.85 }
  }
}
```

OEM / AEMP-style feed:

```json
{
  "adapterKind": "oem_api",
  "payload": {
    "timestamp": "2026-12-01T07:59:00Z",
    "latitude": 32.95,
    "longitude": -96.85,
    "engineHours": 8123.5,
    "fuelLevelPct": 61,
    "faultCodes": [{ "spn": 110, "fmi": 16 }]
  }
}
```

Aux drum sensor:

```json
{
  "adapterKind": "aux_sensor",
  "payload": {
    "timestamp": "2026-12-01T07:59:00Z",
    "drumRpm": 12,
    "drumDirection": "discharging",
    "drumRevolutions": 412,
    "hydraulicPressure": 180,
    "waterAddedLiters": 40,
    "ptoOn": true
  }
}
```

Unknown/unsupported fields are retained in the raw payload, never dropped
silently. Missing signals stay null — Field Pro never invents position,
speed, drum state, or ETA.

## Related modules

- **Dispatch Pilot** — one-plant board, scheduler recommendations,
  dispatcher-approved assignments, CSV import, batch clock, wait/cycle
  reports.
- **Concrete Quality** — fresh-concrete tests per load (temperature ASTM
  C1064, slump ASTM C143, air ASTM C231/C173, unit weight ASTM C138,
  cylinders ASTM C31/C39) against contractor-entered mix spec ranges.
  Sensor-sourced values attach to the active load automatically when a
  device reports ambient temperature, water added, or drum revolutions.
