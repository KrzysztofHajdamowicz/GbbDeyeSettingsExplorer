# Detecting the Deye model

The app picks the register map from what the inverter reports about itself,
before it reads or writes anything else. The same steps work for any client of
the GbbDongle / GbbConnect2 protocol: it is one ordinary read telegram, so no
protocol change is needed. Implementation: `detect()` in `src/profiles.js`;
tests: `test/detect.mjs`.

## 1. Read the identity block

One request, function 0x03, registers 0-54 (55 words):

```
010300000037041C          slave 1, FC03, start 0, count 55
```

If the device answers with an exception or does not answer, retry once with
registers 0-22 (23 words, what ha-solarman reads):

```
01030000001705C4
```

Through GbbOptimizer this is one line of a `toDevice` telegram (GbbDongle
`docs/protocol.md`); answer on `fromDevice` as usual. If neither read
succeeds, stop: the model stays unknown and nothing is written.

## 2. Register 0: device family

| Register 0 | Family | Map |
|---|---|---|
| `0x0500`, `0x0005` | three-phase, low-voltage battery (SG0xLP3) | **lv3** |
| `0x0600`, `0x0601`, `0x0006`, `0x0007`, `0x0008` | three-phase, high-voltage battery (SG01HP3 and larger) | **hv3** |
| `0x0300`, `0x0003` | single-phase hybrid, low-voltage battery (SG0xLP1) | **lv1** |
| `0x0200`, `0x0002` | string inverter | not supported |
| `0x0400`, `0x0004` | micro-inverter | not supported |
| anything else (`0x0103` off-grid, `0x0104` ESS, 0, …) | unknown | not supported |

The `0x0X00` values are in both Deye specifications (three-phase V105.4 and
single-phase V119). The short forms (`0x0005` etc.) and `0x0601`/`0x0007`/
`0x0008` come from ha-solarman's autodetection, which has met them in the
field: ha-solarman labels `0x0007` "HV 6-15 kW" and `0x0008`/`0x0601`
"HV 20-50 kW". ha-solarman treats `0x0103`/`0x0104` as single-phase; this app
refuses them until someone confirms their register map.

## 3. Cross-checks (warnings, never a different map)

| Registers | Meaning | Check |
|---|---|---|
| 3-7 | serial number, 10 ASCII characters (2 per register, high byte first) | 10 characters of `0-9A-Z`, else warn "odd serial": maybe not a Deye, or a wrong slave address |
| 22 (three-phase), 18 (single-phase) | high byte low nibble = MPPT count, low nibble = phases (`0x0203` = 2 MPPT, 3 phases) | three-phase families must report 3 phases |
| 20-21 (three-phase), 16-17 (single-phase) | rated power, 32-bit, **low word first**, 0.1 W | shown to the user; not used to choose |
| 8 (single-phase) | 0-2 single-phase, 3 three-phase, 8 single-phase storage | 3 (or 3 phases in reg 18) on a single-phase family: warn |
| 14 (three-phase) | firmware/protocol word; high byte `0x20` seen on LV three-phase units | `0x20` on an HV family: warn |

A warning is logged and the detected map is still used. Only register 0
chooses the map: it is the one value both Deye documents define for this
purpose.

## 4. Per-map parameters

- **lv1, register 54** ("AC power ratio"): 10 means the power registers
  167-172, 176-179 and 190 count in 10 W, 1 (or anything else) in 1 W.
- **hv3** uses the lv3 register numbers with different units (taken from
  ha-solarman's `deye_p3.yaml`, which keeps LV/HV pairs for every value):
  - battery and voltage settings 0.1 V instead of 0.01 V: 99, 100, 101, 103,
    118-120, 123, 126, 134, 136, 160-165, 210, 211, 215, 587;
  - powers 10 W instead of 1 W: 104, 143, 154-159, 190, 191, 340, 590,
    672-675.

  A client that writes an LV value to an HV inverter writes a tenth of the
  intended voltage or ten times the power. This is the main reason to detect
  instead of trusting a stored choice.

## 5. Manual choice

The user may still pick the model. If the pick differs from the detected
family, use the pick and show a warning that names both. If detection failed
and the user picked nothing, ask: never guess a map, never write.

## 6. When to run it

On every new connection (the inverter behind a plant can be swapped) and
before the first write. The result does not change while connected; it can
be cached per inverter serial number.

## Not verified

The register 0 table and the cross-checks come from the Deye documents and
ha-solarman. On hardware they have been seen only on a three-phase LV unit
(`0x0500`). The HV and single-phase rows, the short forms, register 14 and
register 54 have not been checked on a real inverter.
