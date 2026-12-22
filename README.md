# lr2-redux

Replacement control board for a Litter Robot 2 (LR2) whose original control
board died — built around an ESP32-WROOM mini-form-factor dev board and a
DRV8871 H-bridge motor driver. The stock 12V gearmotor, weight-trigger cat
switch, anti-pinch switch, and Home/Dump hall-effect position sensors were
all still good; this project reuses every one of them as-is, wired into the
new board instead of the dead one.

Adds MQTT + Home Assistant auto-discovery so the unit reports state and accepts a
manual "cycle now" command over WiFi (which also cuts a running wait timer short).

## Bill of materials

| Part | Notes |
|---|---|
| ESP32-WROOM mini-form-factor dev board | already have — GPIO breakout varies by specific mini board (this project's board doesn't expose GPIO13; anti-pinch uses GPIO14 instead — double-check your own board's silkscreen before wiring, don't assume the same pins are broken out) |
| DRV8871 H-bridge breakout | production motor driver as of 2026-07-07; drives the single stock 12V gearmotor. No separate enable/PWM pin — IN1/IN2 are PWM'd directly (see "Motor driver notes" below). The breadboard/diagnostic setup (`env:diagnostic`) still uses an L298N and its ENA line |
| Stock hall-effect sensors (identified as Allegro A1101EUA-T by opening the package — A3144/US5881 are generic substitutes if one ever needs replacing) | **Reused as-is** — these were never the failed part; the original control board was. Home + Dump position sensing, same stock magnets on the globe |
| 2x 10kΩ resistor | pull-ups for the hall sensor outputs (pulled to 3.3V, see wiring notes) |
| 12V → 5V buck converter module (LM2596 or similar, 1A+) | clean logic supply for ESP32 + hall sensors, isolated from motor switching noise |
| Inline fuse, 2A, on the 12V feed | not strictly required, but cheap insurance on a device that runs unattended |
| Stock 12V wall adapter | reused as-is |
| Stock weight-trigger cat switch | reused as-is, wired straight to a GPIO |
| Stock anti-pinch switch | reused as-is, on its **own** GPIO — physically split from the weight switch's shared harness loop; see "Weight switch and anti-pinch switch" below |
| Stock manual cycle button (optional) | reused if present/working |
| 3x LED (green/yellow/red) + 3x current-limit resistor (~330Ω) | replicates the original stock board's status language exactly — see "Status LED" below |

A custom PCB sized to the original controller's footprint is in progress
(EasyEDA). Its schematic/netlist (board "PCB1") implements this exact BOM
and pinout and was checked against the pinout table below as of
2026-07-11; physical layout/routing and fabrication are still open.

## Pinout

| ESP32 pin | Function | Notes |
|---|---|---|
| GPIO26 | Motor IN1 | DRV8871 direction/PWM — forward speed (ledc channel 0, 5kHz) |
| GPIO27 | Motor IN2 | DRV8871 direction/PWM — reverse speed (ledc channel 1, 5kHz) |
| GPIO34 | Hall - Home | input-only pin, needs the external 10k pull-up (no internal pull-up available) |
| GPIO35 | Hall - Dump | input-only pin, needs the external 10k pull-up (no internal pull-up available) |
| GPIO32 | Weight/cat switch | active-low, internal pull-up used |
| GPIO14 | Anti-pinch switch | **active-HIGH** (opposite of every other input here), internal pull-up used — see "Weight switch and anti-pinch switch" below before wiring this one |
| GPIO33 | Manual cycle button (optional) | active-low, internal pull-up used — starts a cycle from `IDLE` or cuts a running `WAIT_TIMER` short; also confirms a `SAFETY_STOP` that needs manual reset |
| GPIO4 | Status LED — green | see "Status LED" below |
| GPIO16 | Status LED — yellow | see "Status LED" below |
| GPIO17 | Status LED — red | see "Status LED" below |
| 5V (from buck) | ESP32 VIN, hall sensor VCC, DRV8871 logic supply | do **not** power the ESP32 straight off the 12V rail — motor switching noise rides right into it, use the isolated buck 5V |
| GND | common ground | tie ESP32 GND, DRV8871 GND, buck converter GND, and 12V supply GND all together |

### Status LED

Three discrete LEDs (green/yellow/red — not a bi-color part) replicate the
original stock board's status language exactly, straight from its manual:

| Signal | Meaning |
|---|---|
| Solid green | Standby, waiting for the cat (`IDLE` / `WAIT_TIMER`) |
| Solid yellow | Actively cycling (any `CYCLE_*`/`BOOT_HOMING` phase) |
| Solid red | Cat sensor active (`CAT_PRESENT`), or a weight-triggered `SAFETY_STOP` |
| Flashing red | Cat sensor active beyond the configurable warning threshold, or `FAULT` |
| Flashing yellow | Anti-pinch-triggered `SAFETY_STOP` specifically |

### Weight switch and anti-pinch switch

These are two separate physical switches, but the **stock harness wires them
in series on one shared 2-wire loop** (confirmed both by direct continuity
trace on this unit and independently by another Litter-Robot teardown/rebuild).
Read as a single combined signal,
they're indistinguishable: "cat present" and "pinch detected" produce the
same reading, and — worse — a pinch that happens while the cat has already
left (i.e., during an actual cycle, exactly when it matters) produces **no
signal change at all**, since the weight switch being open already breaks
the loop regardless of the anti-pinch switch's state.

**This board requires physically splitting the two switches** so each gets
its own dedicated ground return, rather than reading the shared loop as-is:

1. Open the case and trace the internal wiring from each switch to find the
   jumper/splice connecting them together (confirm with a multimeter before
   cutting anything — don't assume the topology).
2. Cut that internal jumper.
3. Run a new ground wire to each switch's now-independent terminal (a
   shared ground point is fine, they don't need separate grounds from each
   other, just each needs *a* ground).
4. The existing harness wires to the connector don't need to change — one
   already lands on GPIO32 (weight switch), the other on GPIO14 (anti-pinch).

Both use the ESP32's internal pull-up (`INPUT_PULLUP`), same as the weight
switch always has — no external resistor needed for either.

**Polarity is different between the two.** The weight switch is
normally-open (active-low: reads HIGH at rest, LOW when the cat's weight
closes it). The anti-pinch switch is **normally-closed and opens on
trip** — confirmed on the bench — so it reads the *opposite* way: LOW at
rest, HIGH when actually tripped. This is a sensible fail-safe design (a
broken wire or disconnected switch reads as "tripped" rather than silently
"fine"), but it means `DebouncedInput` needs an `activeHigh` flag for this
one input — see `antiPinch.begin(PIN_ANTI_PINCH, true, true)` in
`main.cpp`. Getting this backwards is a real, already-caught bug: it would
make `SAFETY_STOP` trigger constantly during normal operation while
missing an actual pinch entirely.

### Hall sensor wiring detail

Digital hall switches like the A3144 need ≥4.5V to operate reliably, but ESP32
GPIOs are **not 5V tolerant**. Power the sensors from the 5V rail, but pull the
open-collector output up to **3.3V** (not 5V) with the 10kΩ resistor:

```
5V ──► Hall VCC
Hall OUT ──┬──► ESP32 GPIO (34 or 35)
           └──[10k]──► 3.3V
Hall GND ──► GND
```

This keeps the sensor's internal circuit happy at 5V while the logic swing on
the GPIO stays within the ESP32's 3.3V-max input range.

## Motor driver notes

- **Production boards use a DRV8871 as of 2026-07-07** (switched from an
  L298N). The DRV8871 has no separate enable/PWM pin — speed control is done
  by PWMing whichever of IN1/IN2 is the active direction and holding the
  other at 0, rather than a static-HIGH direction pin plus a separate PWM'd
  ENA line. `motorStop()`/`motorRunForward()`/`motorRunReverse()` in
  `main.cpp` PWM IN1 (ledc channel 0) and IN2 (ledc channel 1) directly.
  `MOTOR_SPEED` (220/255) still applies, just on IN1/IN2 instead of ENA.
- The breadboard/diagnostic setup (`env:diagnostic`, `diagnostic_main.cpp`)
  still uses an L298N with its ENA line PWM'd on GPIO25 — kept as-is since
  driving that line costs nothing and there was no reason to touch a
  breadboard tool that already works. Don't read GPIO25/ENA references in
  `diagnostic_main.cpp` as still applying to `main.cpp`/production.
- L298N has ~2V forward drop per channel; it'll run warm under sustained load.
  The stock LR2 gearmotor draws well under its 2A/channel rating, so this is a
  non-issue for the short duty cycles here, but give the module some airflow.
  (Applies to the breadboard L298N only, not production DRV8871 boards.)
- Most L298N breakout boards already include the four flyback diodes needed for
  a DC motor — verify yours does before assuming you're covered. The DRV8871
  has integrated flyback protection, so this is a non-issue on production
  boards.
- **Both motor directions are used** — `motorRunForward()` drives Home→Dump,
  `motorRunReverse()` drives Dump→Home. This was corrected 2026-07-05 after
  real hardware testing showed the globe does **not** continue forward past
  Dump all the way back around to Home (an earlier assumption, never
  validated before build-testing existed) — it needs to stop at Dump and
  reverse.

## Firmware

PlatformIO project targeting `esp32dev` / Arduino framework.

1. `cp include/secrets.h.example include/secrets.h` and set `OTA_PASSWORD`. That's
   the only build-time secret left — WiFi and MQTT are configured at runtime, see below.
2. `pio run -e esp32dev -t upload` — builds the firmware **and** the web
   dashboard, flashes the firmware, then automatically flashes the
   dashboard to LittleFS too. One command, nothing else to remember.
3. Power it on. With no WiFi configured yet, it boots straight into setup mode.

The board serves the dashboard itself from then on — `http://lr2redux.local/`
once it's on your network, no separate hosting needed.

**How the one-command build works** (`platformio.ini` + `scripts/build_web.py`):
every `pio run -e esp32dev ...` runs `npm run build:device` first
(`web/` → `./data`), so the dashboard is never stale, and `upload` automatically
chains an `uploadfs` run afterward. If Node/npm aren't installed on the
machine, this step warns and skips rather than failing the firmware build —
tool availability has varied session-to-session on this project. This only
applies to `env:esp32dev`; `env:diagnostic` doesn't touch the web dashboard
at all.

### Serial diagnostics

At 115200 baud, every boot prints its reset cause up front (`Boot reason:
POWERON (1)`, `BROWNOUT (9) [dirty]`, etc. — see `resetReasonName()` in
`main.cpp`), useful for correlating any instability against what actually
caused the last reboot. While WiFi isn't connected, each reconnect cycle
scans first, logs how many APs it found for the configured SSID and which
one's strongest (dBm, channel, BSSID), then connects to that specific AP
rather than an arbitrary one — see "Connecting to the strongest AP" below.
Once connected, a one-line summary prints how many attempts it took plus
RSSI and channel. Independent of that, a serial-only heartbeat (matching
`HEARTBEAT_INTERVAL_MS`, same cadence as the MQTT heartbeat) prints uptime,
free heap, current state, and WiFi status/RSSI every cycle — regardless of
whether MQTT or the dashboard are connected, so a plain serial monitor
alone is enough to watch for memory or connectivity drift over time.

### Connecting to the strongest AP

If more than one access point broadcasts the same SSID (a mesh system, or
several standalone APs covering a house), plain `WiFi.begin(ssid, pass)`
associates with whatever AP the radio happens to see/cache first — not
necessarily the closest or strongest one. `connectWifiIfNeeded()` instead
scans first (non-blocking — async `WiFi.scanNetworks(true)` polled via
`WiFi.scanComplete()` across `loop()` iterations, same pattern the setup
portal's WiFi scan already uses, specifically so a multi-second scan never
delays the safety-interlock checks that run every loop iteration), finds
every AP matching the configured SSID, and connects to the one with the
strongest RSSI by passing its specific channel and BSSID to `WiFi.begin()`.
Falls back to a plain `WiFi.begin(ssid, pass)` if the scan doesn't turn up
a match (e.g. an AP that's momentarily quiet). Re-evaluated on every
reconnect cycle, not just once at boot, so it re-picks the best AP if
conditions change (device moved, an AP goes down, etc.).

### First-time setup / re-configuring WiFi

The board has no WiFi credentials baked in, so the same firmware image works on
any unit. On boot, if nothing's configured yet, it starts a SoftAP + captive
portal instead of trying to connect:

1. Connect to the **`LR2-Redux-Setup`** WiFi network (password `lr2setup`,
   both set in `setup_portal.cpp` if you want to change them).
2. A captive-portal prompt should pop up automatically; if not, browse to
   `http://192.168.4.1`.
3. Scan for your network (or type the SSID manually), enter the WiFi
   password, optionally MQTT host/port/user/pass, and the cat-leaves wait
   timer in minutes.
4. Save. The board reboots and connects to your network.

**To re-enter setup mode later** (change WiFi, move to a new network, fix a
typo): hold the manual cycle button for **10 seconds**. The status LED blinks
fast to confirm, then the board reboots into the same SoftAP portal. This
works regardless of the robot's current state — useful if bad credentials
are the reason it's unreachable in the first place.

Setup mode does nothing else while active: no cycling, no MQTT, no dashboard
WebSocket. The motor is held stopped the whole time.

### State machine

```
BOOT_HOMING → IDLE ⇄ CAT_PRESENT → WAIT_TIMER → CYCLE_TO_DUMP → CYCLE_DUMP_PAUSE → CYCLE_DUMP_SHAKE
                                        │                │                                    │
                                        └── cat returns ─┘                                     ▼
                                                                          CYCLE_TO_HOME → CYCLE_HOME_OVERSHOOT
                                                                                │                    │
                                                                                ▼                    ▼
                                                                          CYCLE_HOME_SETTLE ◄─────────┘
                                                                                │
                                                                                ▼
                                                                              IDLE

   (weight switch trips during BOOT_HOMING/any CYCLE_* phase, OR anti-pinch trips in ANY state)
                                        ▼
                                  SAFETY_STOP ──► resumes motion once both clear:
                                                  anti-pinch clears immediately;
                                                  weight switch needs a 2-minute
                                                  cooldown after it clears, too

              (any sensor-wait phase exceeds its timeout) ──► FAULT ──(MQTT reset_fault)──► BOOT_HOMING
```

- `BOOT_HOMING` doesn't assume it knows which direction Home is from an
  arbitrary starting position — it seeks **Dump first** (forward, same
  direction as a normal cycle's first leg), then reverses to Home from
  there. This avoids assuming a direct forward path to Home is always
  mechanically safe (it could stall against a hard stop if one exists on
  that side) and reuses direction logic already validated for normal
  cycling. Also covered by the `SAFETY_STOP` interlock now, since it's a
  real multi-phase motor sequence, not a single simple spin.
- `WAIT_TIMER` defaults to 7 minutes after the cat leaves, matching stock LR2
  behavior. Configurable at runtime under the dashboard's "Advanced settings"
  (`SettingsCard.tsx`), with a **hard-enforced 2-minute minimum** — both
  client-side and, authoritatively, in `config_api.cpp` — so it can't be set
  low enough to risk cycling while the cat is still in or near the globe.
- **A manual trigger during `WAIT_TIMER` starts the cycle early** rather
  than being ignored until the machine is back at `IDLE` — either the
  physical button (GPIO33) or a `cycle` command over MQTT/WebSocket. It
  takes the exact same transition into `CYCLE_TO_DUMP` that the elapsed
  timer takes, so the cycle runs the full normal sequence and counts toward
  `cycleCount` and the drawer-full tally like any timed cycle; there is no
  separate "manual cycle" bookkeeping. The weight-switch check still runs
  first, so if the cat has come back the machine goes to `CAT_PRESENT` and
  the press is discarded rather than cycling with the cat in the globe.
  (A `cycle` command sent while the cat is *still* present stays latched and
  fires the moment they leave, skipping the wait — same latch that has
  always applied to a request arriving mid-cycle.)
- At Dump, the motor stops and **dwells 5s** (`CYCLE_DUMP_PAUSE`, fixed) so
  waste finishes falling through, then **shakes** briefly — oscillating
  direction every `dumpShakeStepMs` (default 400ms) for `dumpShakeCount`
  total back-and-forth swings (default 3) — to dislodge anything stuck,
  before reversing toward Home. Both are runtime-configurable under the
  dashboard's Advanced Settings or the equivalent MQTT `number` entities
  (see [MQTT topics](#mqtt-topics)) — there's no rotary encoder, so "how
  far" is only controllable as time at the motor's fixed speed, not a true
  angle. `dumpShakeCount: 0` skips the shake phase entirely. Defaults match
  the original hardcoded placeholders, still pending real-hardware tuning.
- At Home, the motor doesn't stop immediately — it **overshoots** for
  `homeOvershootMs` (default 3000ms) past Home in reverse
  (`CYCLE_HOME_OVERSHOOT`), then runs forward again to **settle** back at
  Home (`CYCLE_HOME_SETTLE`), which is what actually ends the cycle. This
  helps litter that piled up to one side during the dump level back out.
  Same runtime-configurable/time-as-distance caveat as the shake settings
  above.
- Each sensor-wait phase (`CYCLE_TO_DUMP`, `CYCLE_TO_HOME`, `CYCLE_HOME_SETTLE`)
  has a 180s timeout (placeholder, pending a real timed measurement);
  exceeding it stops the motor and enters `FAULT`. The
  time-bounded phases (`CYCLE_DUMP_PAUSE`, `CYCLE_DUMP_SHAKE`,
  `CYCLE_HOME_OVERSHOOT`) don't need this — they always advance after their
  own fixed duration.
- If the weight switch trips mid-motion (`BOOT_HOMING`/any `CYCLE_*` phase),
  the motor stops immediately (`SAFETY_STOP`) and resumes from the same
  spot once conditions clear — it does not restart the segment. The
  anti-pinch switch is checked more broadly: it triggers `SAFETY_STOP` from
  **any** state, including `IDLE`/`CAT_PRESENT`/`WAIT_TIMER`, not just
  mid-motion — a pinch condition matters even with the motor stopped (e.g.
  it should block a cycle from ever starting, not just interrupt one
  already running). These are read as two independent inputs (GPIO32 /
  GPIO14); see "Weight switch and anti-pinch switch" above for why that
  requires physically splitting the stock harness rather than wiring it
  as-is.
  - **Weight-only interruption** (default): auto-resumes on its own, but
    only after a **2-minute cooldown** once the weight switch clears — the
    globe doesn't start moving again the instant the cat steps off.
  - **Anti-pinch involvement** (always, not configurable): requires an
    explicit manual reset — press the manual button, or send `resume` over
    MQTT/the dashboard — rather than auto-resuming. This matches the
    original stock board's behavior for a detected pinch specifically.
  - **"Require manual reset after any interruption"** (dashboard Advanced
    Settings, off by default): extends the manual-reset requirement to
    weight-only interruptions too, matching the original stock board
    exactly — with this on, nothing auto-resumes, ever.
- The weight switch being continuously active (cat present) for longer
  than a configurable threshold (`catPresentWarningMin`, default 2 minutes,
  matching the original board, can be set higher but not lower) flags a
  warning — flashing red on the status LED, `catPresentWarning: true` over
  the WebSocket — without interrupting anything. Just a heads-up that the
  cat's been in there a while.

### MQTT topics

MQTT is now strictly between the ESP32 and your broker (for Home Assistant) —
the web dashboard doesn't touch it at all, see
[WebSocket dashboard interface](#websocket-dashboard-interface) below.

| Topic | Direction | Payload |
|---|---|---|
| `lr2redux/state` | publish, retained | `homing`, `idle`, `cat_present`, `waiting`, `cycling`, `safety_stop`, `fault` |
| `lr2redux/cat_present` | publish, retained | `ON` / `OFF` |
| `lr2redux/cycle_count` | publish, retained | integer, persisted across reboots (NVS) |
| `lr2redux/drawer_full` | publish, retained | `ON` once `drawer_cycles` reaches the configured threshold (`drawerFullCycles`, default 10) |
| `lr2redux/drawer_cycles` | publish, retained | integer, cycles since the drawer was last emptied, persisted across reboots |
| `lr2redux/heartbeat` | publish | uptime in seconds, every 30s (raw, no HA discovery — see `lr2redux/uptime_seconds` below for the discoverable version) |
| `lr2redux/cmd` | subscribe | `cycle` (manual trigger — starts a cycle from `IDLE`, or cuts a running `WAIT_TIMER` short), `reset_fault`, `drawer_emptied` (resets `drawer_cycles` to 0), `resume` (confirms a `SAFETY_STOP` that needs manual reset — a no-op otherwise) |
| `lr2redux/uptime_seconds` | publish, retained | uptime in seconds, refreshed every state change and every 30s |
| `lr2redux/rssi` | publish, retained | WiFi signal strength in dBm (`0` when not connected) |
| `lr2redux/ip_address` | publish, retained | current IP, empty string when not connected |
| `lr2redux/firmware_build` | publish, retained | compile-time build timestamp (`__DATE__ __TIME__`) |
| `lr2redux/needs_manual_reset` | publish, retained | `ON`/`OFF` — true only while `state == safety_stop` and it needs an explicit `resume` (anti-pinch involvement, or `requireManualReset`) |
| `lr2redux/cat_present_warning` | publish, retained | `ON`/`OFF` — true only while `state == cat_present` and it's exceeded `catPresentWarningSec` |

Settings-page values are also mirrored on MQTT as read/write topics, matching
the same fields/bounds as the web Settings page's HTTP `/save` (see
[Config HTTP API](#config-http-api) below and `CFG_MIN_*`/`CFG_MAX_*` in
`config.h`). Publishing to a `.../set` topic applies the change immediately —
unlike `/save`, this never reboots the board, since none of these values need
a restart to take effect:

| Setting | State topic | Command topic | Bounds |
|---|---|---|---|
| Wait timer (min) | `lr2redux/wait_timer_min` | `lr2redux/wait_timer_min/set` | ≥ 2 |
| Cat-present warning (min) | `lr2redux/cat_present_warning_min` | `lr2redux/cat_present_warning_min/set` | ≥ 2 |
| Drawer-full threshold (cycles) | `lr2redux/drawer_threshold` | `lr2redux/drawer_threshold/set` | ≥ 1 |
| Home overshoot (ms) | `lr2redux/home_overshoot_ms` | `lr2redux/home_overshoot_ms/set` | 0–15000 |
| Dump shake step (ms) | `lr2redux/dump_shake_step_ms` | `lr2redux/dump_shake_step_ms/set` | 50–5000 |
| Dump shake count | `lr2redux/dump_shake_count` | `lr2redux/dump_shake_count/set` | 0–20 |
| Require manual reset | `lr2redux/require_manual_reset` | `lr2redux/require_manual_reset/set` | `ON`/`OFF` |

An out-of-bounds write is rejected (not applied) and the state topic is
republished with the board's real current value, so the Home Assistant
entity snaps back instead of sticking on the rejected one. WiFi/MQTT network
credentials are deliberately **not** exposed here — bootstrapping MQTT
config over MQTT doesn't work, and credentials over a retained MQTT topic
would be a bad idea regardless — those stay web-portal-only.

Home Assistant MQTT discovery configs are published automatically on connect
under `homeassistant/.../lr2redux/...` — the device, its sensors (including
the ones above), the cycle/reset-fault/resume/drawer-emptied buttons, and the
settings number/switch entities should all appear without any manual
`configuration.yaml` entries.

### WebSocket dashboard interface

The firmware also runs its own async web server (`ESPAsyncWebServer`) with a
WebSocket endpoint at `ws://lr2redux.local/ws`, independent of MQTT. This is
what the web dashboard talks to — no broker, no websocket-listener config, no
extra hop. mDNS (`lr2redux.local`) comes up automatically once the board
joins WiFi, and re-arms itself (along with OTA) on every reconnect, not
just the first connect after boot — it used to silently stop responding
after any WiFi disconnect/reconnect cycle while direct-IP access kept
working fine, since the two don't share any state.

- On connect, and on every state change (plus at least every 5s regardless),
  the board pushes a JSON snapshot:
  ```json
  {
    "state": "idle",
    "catPresent": false,
    "cycleCount": 42,
    "drawerFull": false,
    "drawerCycles": 3,
    "drawerThreshold": 10,
    "uptimeSeconds": 12345,
    "needsManualReset": false,
    "catPresentWarning": false,
    "ipAddress": "192.168.1.42",
    "rssi": -58,
    "firmwareBuild": "Jul 31 2026 10:00:00"
  }
  ```
  `needsManualReset` is only meaningful while `state == "safety_stop"`
  (see the state machine notes above); `catPresentWarning` only while
  `state == "cat_present"`. `rssi` is `0` when not connected — the
  dashboard's Status card checks connection state separately rather than
  treating `0` as "no signal," and shows a qualitative label ("Fair"/"Weak")
  next to the raw dBm value. `firmwareBuild` is the compile-time
  `__DATE__ __TIME__` timestamp, shown in the Status card so you can
  confirm which build is actually running on the device. All of the above
  (plus a few not on the WS stream, like the drawer/cat sensors) are also
  published to MQTT — see [MQTT topics](#mqtt-topics) above.
- Commands go the other way as JSON text frames: `{"cmd":"cycle"}`,
  `{"cmd":"reset_fault"}`, `{"cmd":"drawer_emptied"}`, `{"cmd":"resume"}`
  (confirms a `SAFETY_STOP` that needs manual reset — a no-op otherwise) —
  same command set as the MQTT `lr2redux/cmd` topic, just a different
  transport.
- No auth on either interface currently; see `web/README.md` for the caveat.

### Config HTTP API

Three plain HTTP routes, available both in setup mode (on the SoftAP) and in
normal operation (on the STA connection) — same handlers either way:

| Route | Method | Body / response |
|---|---|---|
| `/scan` | GET | `{"status":"scanning"}` (202, poll again) or `{"networks":[{"ssid","rssi","secure"}]}` (200) |
| `/config` | GET | current `{wifiSsid, mqttHost, mqttPort, mqttUser, waitTimerMin, requireManualReset, catPresentWarningMin, dayStartHour, dayEndHour, drawerFullCycles, homeOvershootMs, dumpShakeStepMs, dumpShakeCount}` (passwords never read back) |
| `/save` | POST | any subset of the same fields plus `wifiPass`/`mqttPass` — only fields present in the body are changed, everything else keeps its current value; blank password fields keep the existing one; saving always reboots the board |

This is what both the captive-portal setup page and the Grommet dashboard's
Settings card use — the dashboard just points at the same host as its
WebSocket connection. `Access-Control-Allow-Origin: *` is set globally so the
dashboard can call it cross-origin during `npm run dev`.

### Usage analytics

`/analytics` (GET) returns visit counts — a "visit" is a fresh occupancy
session (`IDLE` → `CAT_PRESENT`), not every weight-switch bounce, and not
a cat that briefly leaves and returns before `WAIT_TIMER` elapses:

```json
{
  "timeSynced": true,
  "visitBase": 1766000000,   /* oldest visit, epoch seconds (UTC) */
  "visitDeltas": [ /* seconds between each visit and the previous one, up to 299 */ ],
  "dayStartHour": 6,
  "dayEndHour": 20
}
```

- Needs real wall-clock time to bucket visits correctly, so the board syncs
  time over NTP (`pool.ntp.org`, UTC, no DST) once WiFi connects. Visit
  counting is a no-op until that sync completes (`timeSynced: false`) —
  the dashboard's Usage card shows a note while it waits, rather than
  silently miscounting into the wrong hour.
- Stored as a 720-byte (30 days × 24 hours) array in NVS, indexed by
  absolute hours-since-epoch modulo 720 — it self-ages, so data older than
  30 days is naturally overwritten rather than needing an explicit prune
  step. One known edge case: if the board is powered off for **more than**
  30 consecutive days, a hint of data from over a month ago could
  transiently reappear in a slot nothing's overwritten yet — accepted as a
  rare, low-stakes cosmetic inaccuracy rather than adding per-slot
  timestamp tracking to engineer around it.
- The dashboard's Usage card (`UsageCard.tsx`) polls `/analytics` every 60s
  (visit counts change rarely — no need to ride the WebSocket telemetry
  stream), but **computes today/this-week/30-day totals and the daily bar
  chart itself from the raw visit timestamps** (`visitBase` + `visitDeltas`,
  decoded in `useAnalytics.ts`). The device used to also precompute
  `hourly24`/`daily30`/`total*`; those were removed (2026-12-22) to shrink
  the payload on a weak WiFi link, since nothing consumed them. They used a rolling 24-hour window in the device's UTC clock, not a
  real calendar-day boundary in the viewer's own timezone — a visit from
  late last night could otherwise still count as "today" depending on
  what time it is right now. Same reasoning as the Analytics tab's day/
  night split below: classify by calendar day using each timestamp's
  local browser time, not the device's.
- A separate circular buffer (`visitTimes`, 300 raw epoch-second entries,
  ~1.2KB in NVS) records each individual visit's timestamp — enough
  precision for the dashboard's **Analytics tab**, which the summary above
  can't support on its own (hourly counts alone can't reconstruct exact
  visit times or gaps between them). The Analytics tab shows a scrollable
  list of recent visit times and the average time between visits, split
  into **day** and **night** buckets using a configurable hour boundary
  (`dayStartHour`/`dayEndHour`, default 6am–8pm, persisted like every other
  setting and editable right on the Analytics tab). Classification happens
  entirely client-side against each timestamp's *local browser* hour — the
  board's own clock stays UTC/DST-free internally (see NTP setup above), so
  this is the one place that should ever apply the viewer's timezone.
- The day/night averages count **only the time inside each bucket's own
  hours**. Averaging the raw differences between consecutive day visits
  would be wrong: the gap from one evening's last daytime visit to the next
  morning's first swallows the whole night, which inflated a set of ordinary
  2-4h daytime gaps to nearly 8h on real data. Each gap is clipped to its
  own window instead, so that one contributes the daylight at either end and
  none of the night. Time after a window's last visit and before the next
  one's first is still counted - it genuinely elapsed with no visit.

### Persistence, OTA, and the drawer counter

- `cycle_count`, `drawer_cycles`, and the 30-day visit log are stored in NVS
  (`Preferences` library, namespace `lr2redux`) and reloaded on boot, so a
  power cycle or firmware update doesn't lose them.
- `drawer_cycles` increments alongside `cycle_count` but resets independently
  via the `drawer_emptied` MQTT command (wired to the "LR2 Drawer Emptied"
  button in Home Assistant) — publish it after you empty the drawer.
- The drawer-full threshold (`drawerFullCycles`, default 10) is a runtime
  setting, not a compile-time constant — set it under the dashboard's
  Settings tab → Advanced settings ("Cycles until drawer full") based on
  how many cats/cycles your drawer actually holds before it needs emptying.
- OTA updates work two ways, both password-protected with the same
  `OTA_PASSWORD` (from `secrets.h`), both stopping the motor first so an
  update can't land mid-rotation:
  - Command line, via `ArduinoOTA` (hostname `lr2redux`):
    `pio run -t upload --upload-port lr2redux.local` (or its IP).
  - Browser, via the dashboard's Settings tab ("Firmware update" card,
    `FirmwareUpdateCard.tsx`): pick a `.bin` built with `pio run -e
    esp32dev`, enter the OTA password, upload. Backed by a `POST /update`
    route that streams the upload into the ESP32 `Update` library — same
    underlying mechanism as the CLI path, just reachable without a
    terminal. The password is sent as an `X-OTA-Password` request header
    rather than in the multipart body.

## Web dashboard

See [`web/README.md`](web/README.md) — a Grommet + React single-page app that
talks straight to the ESP32's own WebSocket server (no MQTT broker, no
backend), organized into three tabs:

- **Dashboard** — live state, cycle/drawer counts, uptime (days-hours-mins-secs),
  `cycle` / `reset_fault` / `drawer_emptied` / `resume` commands, IP address,
  WiFi signal strength, firmware build timestamp, and a 30-day usage summary
  (`UsageCard.tsx`, today/week/30-day totals plus a daily bar chart, all
  computed client-side from raw visit timestamps in the viewer's own local
  timezone — see "Usage analytics" below).
- **Analytics** — a deeper dive into visit history: the same 30-day visit bar
  chart as the Dashboard tab's Usage card (shared via `VisitChart.tsx` /
  `useDailyVisitBuckets.ts` rather than duplicated), the average time between
  visits split into configurable day/night hours, and a scrollable list of
  recent visit times with a CSV export (all up to 300 stored visits, not just
  the ones shown on-screen).
- **Settings** — WiFi/MQTT/wait-timer plus a collapsible "Advanced settings"
  section (cat-present warning, manual-reset behavior, cycles-to-drawer-full,
  home overshoot, dump shake step/count — all also mirrored on MQTT, see
  [MQTT topics](#mqtt-topics) above) over the same config HTTP API the setup
  portal uses, plus a firmware update uploader directly from the browser.
  Saving polls `/config` afterward until the board reconnects, since it
  reboots immediately after responding — avoids a misleading "save failed"
  from the connection dropping before the browser finishes reading the
  response, and means no manual page refresh is needed to see the new values.

**The board serves this itself** — `npm run build:device` in `web/` builds it
straight into `./data`, which `pio run -t uploadfs` flashes to LittleFS. Once
the board's on your network, `http://lr2redux.local/` just works, no separate
hosting. It auto-detects it's being served by the device and points its
WebSocket/API calls at `window.location` accordingly — no config needed. You
can still run it standalone with `npm run dev` for development, or point a
separately-hosted build at a different board by typing its address into the
dashboard's device field.

## Future work / not included

- No local fallback if the MQTT broker is unreachable — the state machine
  itself doesn't depend on MQTT, but drawer/cycle telemetry silently stops
  publishing to Home Assistant until it reconnects. The WebSocket dashboard
  is unaffected either way, since it never touches the broker.
