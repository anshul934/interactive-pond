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
with the radar configured on COM4; the local WebSocket connection does not require
Wi-Fi. Turning the toggle off disconnects the pond input. Sensor coordinates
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
for its JavaScript and WASM runtime.

## Modules

- `src/main.js` composes the simulation and connects the camera control.
- `src/PondSimulation.js` contains pond rendering, fish behavior, and settings.
- `src/input/InputManager.js` exposes source-independent interaction state.
- `src/input/PointerInput.js` adapts pointer and touch events.
- `src/input/CameraInput.js` adapts the MediaPipe hand tracker.
- `src/input/Ld2450SensorInput.js` reads live LD2450 tracks from RoomSense.
- `src/simulation/FrogNpc.js` provides non-interactive frog pond visitors.

## Run with RoomSense

1. Connect the ESP32's forwarded LD2450 serial stream to COM4.
2. In `C:\Users\Atheesh\roomsense`, run `python -m roomsense`. The supplied
   config selects COM4, disables Wi-Fi sensing and auto-detection, and starts
   the local dashboard and WebSocket feed.
3. In this folder, run `node .\serve.mjs` and open the pond page at
   `http://localhost:8000/serene_webgl_koi_pond_simulation.html`.
4. Press **Sensor**. The status reports whether RoomSense is connected and
   whether it is receiving LD2450 tracks.

The browser and RoomSense communicate over the PC's loopback interface, so
they do not need a Wi-Fi connection. The ESP32 receives the radar at 256000
baud on UART2 and forwards the unchanged bytes to the PC on COM4 at 115200 baud;
the RoomSense config sets that PC-facing baud. RoomSense sends room-normalized
track coordinates over WebSocket; the pond
maps those coordinates to its canvas. Do not start RoomSense with
`--simulate` when using the physical radar.
