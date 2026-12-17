import * as THREE from "three";
import { createPondSimulation } from "./PondSimulation.js";
import { InputManager } from "./input/InputManager.js";
import { RadarPreview } from "./input/RadarPreview.js";

const canvas = document.getElementById("webglCanvas");
const cameraVideo = document.getElementById("cameraVideo");
const cameraStatus = document.getElementById("cameraStatus");
const sensorStatus = document.getElementById("sensorStatus");
const mirrorSensorMovementToggle = document.getElementById("chkMirrorSensorMovement");
const controlsElements = {
  header: document.getElementById("appControlsHeader"),
  modes: document.getElementById("modeToolbar"),
  settings: document.getElementById("settingsDrawer"),
  radarPreview: document.querySelector(".radar-preview"),
  cameraPreview: document.getElementById("cameraPreview")
};
const desktopMode = new URLSearchParams(window.location.search).has("desktop");
const radarPreview = new RadarPreview(
  document.getElementById("radarPreviewCanvas"),
  document.getElementById("radarPreviewStatus")
);
const radarPreviewPanel = document.querySelector(".radar-preview");
const roomsenseUrl = new URLSearchParams(window.location.search).get("roomsense") || undefined;
const input = new InputManager(canvas, cameraVideo, cameraStatus, sensorStatus, roomsenseUrl);
input.setSensorMirrored(mirrorSensorMovementToggle.checked);
if (desktopMode) input.startSensor();
let bindPondUI;
let inputUIController;
function bindInputControls(uiDocument) {
  inputUIController?.abort();
  inputUIController = new uiDocument.defaultView.AbortController();
  const { signal } = inputUIController;
  const cameraButton = uiDocument.getElementById("cameraToggleBtn");
  const cameraIcon = uiDocument.getElementById("cameraToggleIcon");
  const sensorButton = uiDocument.getElementById("sensorToggleBtn");
  const sensorIcon = uiDocument.getElementById("sensorToggleIcon");
  const mirrorToggle = uiDocument.getElementById("chkMirrorSensorMovement");

  const setSensorButtonState = enabled => {
    sensorButton.title = enabled ? "Disable LD2450 sensor input" : "Enable LD2450 sensor input";
    sensorButton.setAttribute("aria-label", sensorButton.title);
    sensorButton.classList.toggle("active", enabled);
    sensorIcon.className = enabled
      ? "fa-solid fa-tower-broadcast text-sm text-cyan-300"
      : "fa-solid fa-tower-broadcast text-sm";
  };
  setSensorButtonState(input.sensorEnabled);

  mirrorToggle.addEventListener("change", () => {
    input.setSensorMirrored(mirrorToggle.checked);
  }, { signal });

  cameraButton.addEventListener("click", async () => {
    cameraButton.disabled = true;

    try {
      if (input.cameraEnabled) {
        input.stopCamera();
        cameraStatus.textContent = "Camera off";
        cameraButton.title = "Enable camera input";
        cameraButton.setAttribute("aria-label", "Enable camera input");
        cameraButton.classList.remove("active");
        cameraIcon.className = "fa-solid fa-camera text-sm";
      } else {
        cameraStatus.textContent = "Starting camera...";
        const ready = await input.startCamera();
        if (ready) {
          cameraStatus.textContent = "Camera on";
          cameraButton.title = "Disable camera input";
          cameraButton.setAttribute("aria-label", "Disable camera input");
          cameraButton.classList.add("active");
          cameraIcon.className = "fa-solid fa-camera text-sm text-cyan-300";
        } else {
          const message = input.camera?.statusMessage ?? cameraStatus.textContent;
          cameraStatus.textContent = message;
          cameraButton.title = message;
          cameraButton.setAttribute("aria-label", message);
          cameraButton.classList.remove("active");
          cameraIcon.className = "fa-solid fa-camera text-sm";
        }
      }
    } catch (error) {
      console.error("[App] Camera startup failed:", error);
      const message = `Camera unavailable: ${error.message}`;
      cameraStatus.textContent = message;
      cameraButton.title = message;
      cameraButton.setAttribute("aria-label", message);
      cameraButton.classList.remove("active");
      cameraIcon.className = "fa-solid fa-camera text-sm";
    } finally {
      cameraButton.disabled = false;
    }
  }, { signal });

  sensorButton.addEventListener("click", () => {
    if (input.sensorEnabled) {
      input.stopSensor();
      setSensorButtonState(false);
      return;
    }

    if (input.startSensor()) {
      setSensorButtonState(true);
    }
  }, { signal });
}
let controlsWindow = null;
function openControlsTab() {
  if (controlsWindow && !controlsWindow.closed) {
    controlsWindow.focus();
    return true;
  }

  controlsWindow = window.open("", "pond-controls");
  if (!controlsWindow) {
    console.warn("[App] Controls tab was blocked. Allow pop-ups for this page or press C to open it.");
    return false;
  }

  const controlsDocument = controlsWindow.document;
  controlsDocument.open();
  controlsDocument.write(
    '<!doctype html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
    "<title>Pond Controls</title></head><body></body></html>"
  );
  controlsDocument.close();
  controlsDocument.documentElement.classList.add("controls-tab-root");
  controlsDocument.body.className = Array.from(document.body.classList)
    .filter(className => className !== "controls-in-separate-tab")
    .concat("controls-tab")
    .join(" ");

  document.head.querySelectorAll('link[rel="stylesheet"], style').forEach(style => {
    controlsDocument.head.appendChild(style.cloneNode(true));
  });
  const shell = controlsDocument.createElement("main");
  shell.className = "controls-tab-shell";
  shell.innerHTML = `
    <header class="controls-tab-heading">
      <div>
        <div class="controls-tab-eyebrow">Interactive pond</div>
        <h1>Control Center</h1>
        <p>Manage inputs, live previews, and pond behavior.</p>
      </div>
    </header>
    <section class="controls-tab-card">
      <div class="controls-tab-card-heading">
        <div class="controls-tab-section-label">Inputs</div>
        <h2>Choose your input sources</h2>
        <p>Enable camera tracking, RoomSense, or pond audio.</p>
      </div>
      <div data-controls-slot="header"></div>
    </section>
    <section class="controls-tab-preview-grid">
      <article class="controls-tab-card">
        <div class="controls-tab-card-heading">
          <div class="controls-tab-section-label">Camera</div>
          <h2>Hand tracking preview</h2>
          <p>Camera preview appears here when camera input is enabled.</p>
        </div>
        <div data-controls-slot="cameraPreview"></div>
      </article>
      <article class="controls-tab-card">
        <div class="controls-tab-card-heading">
          <div class="controls-tab-section-label">RoomSense</div>
          <h2>Radar tracking preview</h2>
          <p>View the room and live visitor positions from the sensor.</p>
        </div>
        <div data-controls-slot="radarPreview"></div>
      </article>
    </section>
    <section class="controls-tab-lower-grid">
      <article class="controls-tab-card">
        <div class="controls-tab-card-heading">
          <div class="controls-tab-section-label">Interaction</div>
          <h2>Choose a pond action</h2>
          <p>Select how pointer and visitor activity affects the pond.</p>
        </div>
        <div data-controls-slot="modes"></div>
      </article>
      <article class="controls-tab-card">
        <div class="controls-tab-card-heading">
          <div class="controls-tab-section-label">Environment</div>
          <h2>Pond settings</h2>
          <p>Adjust the atmosphere, water, koi, and sensor response.</p>
        </div>
        <div data-controls-slot="settings"></div>
      </article>
    </section>`;
  controlsDocument.body.appendChild(shell);
  Object.entries(controlsElements).forEach(([slot, element]) => {
    shell.querySelector(`[data-controls-slot="${slot}"]`)
      .appendChild(controlsDocument.adoptNode(element));
  });
  if (bindPondUI) bindPondUI(controlsDocument);
  bindInputControls(controlsDocument);
  controlsWindow.focus();
  return true;
}

document.addEventListener("keydown", event => {
  const target = event.target;
  if (event.key.toLowerCase() !== "c" || event.repeat ||
      (target instanceof HTMLElement &&
       (target.isContentEditable || target.matches("input, textarea, select")))) {
    return;
  }
  openControlsTab();
});
if (!desktopMode) {
  window.addEventListener("load", openControlsTab, { once: true });
}

const radarPreviewTimer = window.setInterval(() => {
  radarPreviewPanel.hidden = false;
  radarPreview.update(input.sensor);
}, 100);

try {
  bindPondUI = createPondSimulation(THREE, input);
} catch (error) {
  if (!(error instanceof Error) || !error.message.startsWith("Error creating WebGL context")) {
    throw error;
  }

  console.error("[App] Pond startup failed because Chrome could not create a WebGL context:", error);
  window.clearInterval(radarPreviewTimer);
  document.getElementById("graphicsError").hidden = false;
}

window.addEventListener("beforeunload", () => {
  window.clearInterval(radarPreviewTimer);
  input.stopCamera();
  input.stopSensor();
  if (controlsWindow && !controlsWindow.closed) controlsWindow.close();
});
