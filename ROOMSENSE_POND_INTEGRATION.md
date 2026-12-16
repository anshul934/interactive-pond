# RoomSense x Pond Simulation

---

## 1. What this integration is

The pond is a WebGL koi pond with one shared input interface:

```text
pointer / touch   ─┐
camera hands      ─┼─> InputManager ─> PondSimulation
RoomSense / radar ─┘
```

The pond does not need to know whether a visitor came from a mouse, a hand,
or a room sensor. It receives a normalised visitor position and movement
information, then updates koi targets, ripples, lily pads and visual effects.

**Current state:** the pond sensor toggle connects to the local RoomSense
WebSocket and uses live LD2450 tracks. The ESP32 creates the `RoomSense`
access point and sends raw LD2450 bytes to RoomSense over TCP.

---

## 2. System overview

```text
  ┌──────────────┐
  │ LD2450 radar │  room position
  └──────┬───────┘
         │ radar UART
         v
  ┌────────────────────────┐
  │ ESP32 AP + TCP server  │  192.168.4.1:9001
  └───────────┬────────────┘
              │ Wi-Fi / TCP
         v
┌─────────────────┐
│    RoomSense    │
│   Python hub    │
└────────┬────────┘
         │ WebSocket over localhost
         │ JSON state message, about 20 Hz
         v
┌─────────────────────────┐
│  Browser / pond app     │
│  InputManager adapter   │
└────────┬────────────────┘
         │ pond visitor state
         v
┌─────────────────────────┐
│  PondSimulation         │
│  koi, ripples, pads,etc │
└─────────────────────────┘
```

RoomSense takes radar inputs to track people in range. For the pond, the most important fields are:

| RoomSense field | Meaning | Pond use |
|---|---|---|
| `tracks[].slot` | Stable-ish person identifier | Reuse the same visitor identity |
| `tracks[].x`, `tracks[].y` | Position in metres | Convert to pond pixels |
| `tracks[].nx`, `tracks[].ny` | Normalised room position | Map directly to the pond |
| `tracks[].px`, `tracks[].py` | Optional calibrated projector position | Prefer when projection calibration is enabled |
| `tracks[].speed` | Movement speed | Motion / ripple / idle behaviour |
| `count` | Number of visible people | Visitor count |
| `occupied` | Room occupied by radar or Wi-Fi | Optional ambience or idle state |
| `movement` | Combined room movement | Optional global pond energy |
| `events[]` | Enter, leave and zone events | Effects or scene changes |

Room width and depth come from the RoomSense `hello` message. The pond can
use those values instead of assuming the current demo room is exactly
5 m by 4 m.

---

## 3. Architecture

### RoomSense side

- The Python hub reads radar data over TCP or serial.
- The fusion layer converts sensor readings into one room-state message.
- The web output sends a `hello` message when a client connects.
- It then sends `state` messages containing tracks.

The existing feed is read-only and reconnect-friendly. A browser client can
use the RoomSense JavaScript helper and receive updates through callbacks.

### Pond side

The pond has three input providers:

1. **PointerInput** - mouse input.
2. **CameraInput** - MediaPipe hand tracking.
3. **Ld2450SensorInput** - live RoomSense WebSocket client.

`InputManager` chooses an active provider and produces a normalised
`visitor` list. Sensor tracks become entries with:

```text
id       "roomsense:ld2450:<slot>"
x, y     pond viewport pixels
active   track is present
moved    track moved enough to count as movement
speed    pixel or room movement speed
action   false for a sensor track
source   "ld2450"
```

The sensor adapter takes precedence over pointer and camera input while its
tracks are active. Turning sensor input off allows the normal input provider
to take over again.

---

## 4. Data flow

### Live flow

```text
LD2450 --UART2 256000--> ESP32 SoftAP --TCP 9001--> RoomSense
                         192.168.4.1      raw bytes
                                               │
                                               v
RoomSense parser, tracking and fusion
        │
        │ state.tracks[].px / py when calibrated, otherwise nx / ny
        │ over localhost WebSocket
        v
Ld2450SensorInput.read()
        │
        │ normalised room position
        v
InputManager.update()
        │
        │ px -> pond horizontal position (fallback: nx)
        │ 1 - py -> pond vertical position (fallback: 1 - ny)
        v
PondSimulation.animate()
        │
        ├── move koi targets
        ├── detect idle/moving visitors
        ├── nudge lily pads
        ├── place visitor ripples/shadows
        └── startle a nearby frog
```

The y-axis is deliberately inverted: increasing RoomSense depth is mapped
towards the top of the pond.

The adapter ignores simulated RoomSense sessions, rejects malformed or
zero-confidence tracks, clears stale data, and retries a dropped WebSocket.
With no live tracks, the pond falls back to its normal pointer/camera input.
The compact radar preview shows the configured room, radar view direction and
live track slots.

---

## 5. Coordinate mapping

RoomSense uses metres with `(0, 0)` at the configured room corner:

```text
x -> left to right across the room
y -> front to back / depth
```

Without projection calibration, the pond maps room-normalized coordinates as:

```text
pondX = canvasLeft + (track.x / room.width)  * canvasWidth
pondY = canvasTop  + (1 - track.y / room.depth) * canvasHeight
```

When RoomSense projection calibration is enabled, the pond instead uses
`tracks[].px` and `tracks[].py`, mapped across the full canvas. This lets the
homography account for the projected floor outline; without those fields, the
pond falls back to `nx`/`ny`. `px`/`py` are optional and are only included when
`projection.enabled` is true in the RoomSense configuration.

The pond settings drawer has a **Mirror sensor movement** toggle, enabled by
default. When enabled, only the horizontal RoomSense input is reversed before
it is mapped to the pond; the radar preview continues to show the sensor's
unmodified room coordinates.

The values are clamped to the pond, because radar noise or a mounting/config
error may place a point slightly outside the room.

**Example:**

```text
room: 5 m wide, 4 m deep
track: x = 2.5 m, y = 1.0 m

pondX = 50% across
pondY = 75% from the top
```

---

## 6. Behaviour in the pond

Visitor movement can create pond reactions:

- Moving koi aim for or travel near visitor positions.
- Stationary visitors can attract koi after all food is eaten.
- A nearby quick movement can affect lily pads or a frog.
- Multiple RoomSense tracks remain separate, with separate IDs.
- Low movement stays calm; fast movement produces stronger reaction states.
- RoomSense tracks do not perform hand gestures, because they have no hand
  landmarks or pinch state.

The pond uses `moved` and `speed` for movement-aware behaviour. The sensor
adapter therefore should calculate a small threshold rather than forwarding
every tiny radar fluctuation as movement.

---

## 7. Running the demo

From the pond folder:

```powershell
node .\serve.mjs
```

Open:

```text
http://localhost:8000/serene_webgl_koi_pond_simulation.html
```

For live RoomSense, first ensure `C:\Users\Atheesh\roomsense\config.json`
uses the correct room dimensions and radar mounting position, with
`radars[0].transport` set to `tcp`, `tcp_host` to `192.168.4.1`,
`tcp_port` to `9001`, and `wifi.enabled` set to `false`. The checked-in
working config selects TCP and disables Wi-Fi sensing.

```powershell
cd C:\Users\Atheesh\roomsense
python -m roomsense
```

In another terminal, start the pond server. Then press **Sensor** to connect
the pond to RoomSense. Its status indicates connection and track reception.
The dashboard and WebSocket feed are available locally at:

```text
dashboard: http://localhost:8080
feed:      ws://localhost:8765
```

The browser reconnects automatically if the hub restarts. Sensor traffic
between the ESP32 and RoomSense uses the ESP32 Wi-Fi network; RoomSense-to-pond
WebSocket traffic stays on the PC's loopback interface.


---

## 8. Important design note

RoomSense and the pond are best kept loosely connected:

- RoomSense owns sensing, geometry and tracking.
- The pond owns the visual experience and interaction effects.
- `InputManager` is the adapter boundary.
- The pond should degrade safely when there is no data.

This separation makes it possible to swap between simulated tracks, one
LD2450, multiple radars, camera input or pointer input without rewriting the
pond simulation.


## 9. Testing ESP32

Downloaded CP210x_Universal_Windows_Driver driver after system failed to recognise ESP32 COM port.
Created a PlatformIO project in VSCode with the Espressif ESP32 Dev Module configuration and Arduino framework.
Tested the ESP32's serial communication with basic firmware with the Baud rate set at 115200.

![alt text](<Screenshot 2026-11-26 110612.png>)

Proceeded to test the onboard LED of the ESP32 

![alt text](<Screenshot 2026-11-26 112325.png>)

Confirmed that the ESP32 is working without issues.

## 10. Testing HLK-LD2450

Connected the HLK-LD2450 to the ESP32 with female to female jumper cables and established a UART connection.
Wrote a program to start a UART2 conection with the LD2450 at 256000 baud rate and print the received frames in hexadecimal.
Could not decide if frames being recieved are valid frames or not, so built a basic python script to visualise the input frames.

![alt text](<Screenshot 2026-11-26 194353.png>)

Confirmed the working condition of the HLK-LD2450 radar sensor.

## 11. Connecting to RoomSense

Configured RoomSense to read serial data over COM port by automatically detecting active COM ports.
Was recieving no input LD2450 data frames from the ESP32 over the COM port.
Noticed that the ESP32 was set to 115200 baud rate and the LD2450 was set to 256000 baud rate and RoomSense was reading the ESP32 at 256000 baud rate, which caused a misalignment of baud rates, causing the data frames to not be read.
Fixed the issue by aligning the baud rate of the PC and ESP32.

Configured RoomSense to explicitly read data over COM4.
Connected RoomSense and Pond simulation over a localhost websockets connection through which pond simulation takes input from the sensor.
Pond Simulation was now able to track body's movements but was still not converting it into pond input.
Fix was a simple label mismatch in InputManager.js .


![alt text](<Screenshot 2026-11-27 102302.png>)

Had difficulty visualising visitor's location so built a radar input visualiser called radar preview.