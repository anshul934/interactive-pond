# Interactive Pond

An interactive, immersive experience themed around a living pond ecosystem. Explore animated water, koi, lily pads, rocks, and frogs using pointer or touch input, camera-based hand tracking, or an optional RoomSense radar.

## Overview

The pond responds to visitors rather than acting as a passive scene. Movement creates ripples and wakes; interactions can disturb fish, move lily pads, and trigger other ecosystem behaviors. Camera input supports hand gestures, while pointer and touch controls work without a camera or sensor.

The project is a browser-based experience built with JavaScript, Three.js, WebGL shaders, and 2D canvas rendering. It does not require a package installation to run locally.

## Features

- Animated water with procedural waves, reflections, ripples, and underwater depth effects.
- Koi with multi-segment swimming, wandering, visitor interactions, and food-seeking behavior.
- Floating lily pads that respond to visitors and other pond activity.
- A frog NPC that swims between lily pads and reacts to changes in the pond.
- Daylight, twilight, night, and moss atmosphere themes, plus controls for water flow, reflections, koi population, ripple strength, and lily pads. Automatic dusk recurs every 4–7 minutes; manual Twilight also activates its environmental effects.
- Multiple input options: pointer/touch, camera hand tracking, and optional LD2450 radar through RoomSense.

## Getting Started

### Requirements

- Node.js
- A modern browser with WebGL support
- Camera permission for camera-based hand tracking

### Run locally

From the repository root, start the included static server:

```powershell
node .\serve.mjs
```

Open [http://localhost:8000/serene_webgl_koi_pond_simulation.html](http://localhost:8000/serene_webgl_koi_pond_simulation.html). Keep the terminal open while using the experience; press `Ctrl+C` to stop the server.

To use another port:

```powershell
$env:PORT = 8001
node .\serve.mjs
```

Camera tracking loads MediaPipe resources when camera mode is enabled, so camera mode may need internet access. Pointer and touch interaction do not require camera setup. Three.js is included locally in `vendor/three`.

The pond requires WebGL. If Chrome reports that WebGL is unavailable, check `chrome://settings/system` for **Use graphics acceleration when available**, relaunch Chrome, and review `chrome://gpu`. If WebGL remains disabled, the browser may be blocked by policy or a graphics-driver issue.

## Desktop application

The Pond Simulation desktop app opens a setup window first. Edit the radar
connection there, run either RoomSense calibration from its guided prompt, and
start the pond on the selected display. The pond opens fullscreen without
overlays; press `F11` to toggle fullscreen, `Escape` to leave it, use the
native title bar to move or control the window, and press `C` to open the existing pond control
panel in a separate window. Active-area and projection calibration are separate
steps; projection calibration does not enable the active-area filter.

Build a Windows x64 installer from this folder with the matching RoomSense
repository beside it:

```powershell
npm ci
$env:ROOMSENSE_DIR = 'C:\path\to\roomsense'
npm run dist:win
```

The installer is written to `release/`. Build for macOS or Linux on that OS
with `npm run dist:mac` or `npm run dist:linux`; PyInstaller and Electron
produce platform-specific applications. User configuration is stored in the
operating system's application-data folder, not in the installation.

## Interacting with the Pond

- **Pointer or touch:** Move over the pond to interact. Click or tap to perform the selected action.
- **Camera:** Enable Camera and allow access. Move a tracked hand to interact; pinch to activate the selected action. Multiple hands can be tracked.
- **Sensor:** Enable Sensor to receive live visitor tracks from a local RoomSense service.
- **Controls tab:** The control center opens in a separate browser tab by default. Allow pop-ups for the pond page; if your browser blocks it, the pond tab stays pond-only and you can press `C` to open controls. Press `C` again if you close the controls tab.
- **Controls:** Use the control center to manage camera and sensor inputs, previews, interaction modes, atmosphere, water, koi, lily pads, and mirroring. **Mirror sensor movement** flips RoomSense visitor positions left-to-right in the pond; it is enabled by default.

## Architecture

The application separates input sources from pond behavior. Input adapters provide visitor state to the simulation, so the pond does not need to implement device-specific tracking.

```text
Pointer / Camera / RoomSense sensor
                 |
          Input adapters
                 |
           InputManager
                 |
          PondSimulation
                 |
   WebGL water + canvas-rendered pond
```

### Data flow

1. `PointerInput`, `CameraInput`, or `Ld2450SensorInput` reads its respective input source.
2. `InputManager` turns input into a shared visitor state, including position, movement, activity, and any available gesture or hand-tracking data.
3. Each animation frame, `PondSimulation` reads that state and updates visitor interactions, water effects, fish, rocks, lily pads, and the frog.
4. The scene is rendered using the WebGL water shader and canvas-based underwater and foreground layers.

### Main components

| Path | Responsibility |
| --- | --- |
| `serene_webgl_koi_pond_simulation.html` | Application page, interface controls, styles, and local Three.js import map. |
| `src/main.js` | Creates the input manager and pond simulation; connects camera, sensor, and radar-preview controls. |
| `src/PondSimulation.js` | Pond state, interaction behavior, ecosystem simulation, water shader, and rendering loop. |
| `src/input/InputManager.js` | Coordinates input providers and exposes a shared visitor state to the simulation. |
| `src/input/PointerInput.js` | Pointer and touch input adapter. |
| `src/input/CameraInput.js` | Camera lifecycle and MediaPipe hand tracking. |
| `src/input/Ld2450SensorInput.js` | RoomSense WebSocket client for live LD2450 tracks. |
| `src/input/RadarPreview.js` | Draws the optional room and radar-track preview. |
| `src/simulation/FrogNpc.js` | Frog movement and lily-pad behavior. |
| `serve.mjs` | Small local static-file server. |
| `vendor/three/` | Locally bundled Three.js module and its license. |

## RoomSense Integration

RoomSense is an optional external service; its source and hardware firmware are not part of this repository. When Sensor mode is enabled, the browser connects to `ws://127.0.0.1:8765`, receives room-normalized LD2450 tracks, and maps those tracks to pond visitor positions. A radar preview shows the room and live tracks while the sensor mode is on.

To use a physical sensor, start and configure RoomSense separately, then run this pond application locally and enable **Sensor**. The browser-to-RoomSense connection uses the local computer and does not require internet access.

## Repository Scope

This repository contains the pond experience, its browser input adapters, and the optional RoomSense client-side integration. It does not include the RoomSense service, sensor firmware, or hardware configuration.
