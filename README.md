# Serene WebGL Koi Pond

The pond is split into a simulation module and interchangeable input providers.
The simulation consumes a single input state (`x`, `y`, `active`, `moved`, and
`action`) and does not need to know whether it came from a pointer or a camera.

## Run locally

Camera access requires a secure browser context. With Node.js installed, serve
this folder from `localhost` rather than opening the HTML file directly:

```powershell
node .\serve.mjs
```

Then open `http://localhost:8000/serene_webgl_koi_pond_simulation.html` and
allow camera access when prompted. Camera input uses MediaPipe hand tracking;
move an index finger to steer and pinch to trigger the selected pond action.
It tracks up to four hands as separate visitor targets; movement, pinch
actions, and stationary-hand interactions are processed independently for
each hand. Nearby koi approach stationary hands after all available food has
been eaten.
Pointer and touch input remain available without enabling the camera. The
Sensor toggle connects to the RoomSense WebSocket at `127.0.0.1:8765` and maps
live LD2450 tracks across the pond. A compact radar preview shows the room,
radar direction and tracked positions. Run RoomSense on this same computer
with the radar configured to use the ESP32 TCP bridge; the local WebSocket
connection does not need Internet access. Turning the toggle off disconnects
the pond input. Sensor coordinates
map across the pond, with increasing room depth mapped upward on screen; the
sensor visitor has a small shadow rather than a hand silhouette and does not
trigger gestures. The RoomSense radar position and room dimensions in
`C:\Users\Atheesh\roomsense\config.json` must match the installed sensor and
room.
Moving a pointer or dipped hand across a lily pad nudges it and gives it
momentum; pads separate when they collide, and koi can brush them as they swim
underneath. A quick nearby movement can also startle a perched frog.
Keep the terminal open while using the simulation and press `Ctrl+C` to stop
the server. To use a different port, set `PORT` before starting it, for example
`$env:PORT = 8001; node .\serve.mjs`.

The local camera adapter is loaded with the app, before the camera button is
used. MediaPipe is loaded only when camera input is enabled, with CDN fallbacks
for its JavaScript and WASM runtime. The pond renderer is bundled locally, so
the simulation and its controls work without Internet access while connected
to the ESP32 network.

## Modules

- `src/main.js` composes the simulation and connects the camera control.
- `src/PondSimulation.js` contains pond rendering, fish behavior, and settings.
- `src/input/InputManager.js` exposes source-independent interaction state.
- `src/input/PointerInput.js` adapts pointer and touch events.
- `src/input/CameraInput.js` adapts the MediaPipe hand tracker.
- `src/input/Ld2450SensorInput.js` reads live LD2450 tracks from RoomSense.
- `src/simulation/FrogNpc.js` provides non-interactive frog pond visitors.

## Run with RoomSense

1. Stop RoomSense if it is running. In PlatformIO, open
   `C:\Users\Atheesh\Documents\PlatformIO\Projects\test_esp\include\roomsense_secrets.h`
   and replace `replace-with-your-own-password` with a private password of 8
   to 63 characters. Do not share or commit this file.
2. In the PlatformIO project, click **Upload**. The ESP32 creates the
   `RoomSense` Wi-Fi network and serves the raw radar stream at
   `192.168.4.1:9001`.
3. Join the PC to the ESP32's `RoomSense` Wi-Fi network. Internet access is
   not needed while connected to this local network.
4. In `C:\Users\Atheesh\roomsense`, run `python -m roomsense`. The supplied
   config connects to the ESP32 over TCP, disables Wi-Fi sensing and
   auto-detection, and starts the local dashboard and WebSocket feed.
5. In this folder, run `node .\serve.mjs` and open the pond page at
   `http://localhost:8000/serene_webgl_koi_pond_simulation.html`.
6. Press **Sensor**. The status reports whether RoomSense is connected and
   whether it is receiving LD2450 tracks.

The sensor-to-RoomSense connection uses the ESP32's Wi-Fi and TCP. RoomSense
to pond communication still uses the PC's loopback WebSocket and works without
Internet access. The ESP32 receives radar data at 256000 baud on UART2/GPIO16;
TCP forwards those raw bytes to RoomSense. RoomSense then sends room-normalized
track coordinates to the pond. Do not start RoomSense with `--simulate` when
using the physical radar.
