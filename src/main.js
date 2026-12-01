import * as THREE from "three";
import { createPondSimulation } from "./PondSimulation.js";
import { InputManager } from "./input/InputManager.js";
import { RadarPreview } from "./input/RadarPreview.js";

const canvas = document.getElementById("webglCanvas");
const cameraVideo = document.getElementById("cameraVideo");
const cameraStatus = document.getElementById("cameraStatus");
const cameraButton = document.getElementById("cameraToggleBtn");
const cameraIcon = document.getElementById("cameraToggleIcon");
const sensorStatus = document.getElementById("sensorStatus");
const sensorButton = document.getElementById("sensorToggleBtn");
const sensorIcon = document.getElementById("sensorToggleIcon");
const radarPreview = new RadarPreview(
  document.getElementById("radarPreviewCanvas"),
  document.getElementById("radarPreviewStatus")
);
const radarPreviewPanel = document.querySelector(".radar-preview");
const input = new InputManager(canvas, cameraVideo, cameraStatus, sensorStatus);
const radarPreviewTimer = window.setInterval(() => {
  radarPreviewPanel.hidden = !input.sensorEnabled;
  radarPreview.update(input.sensor);
}, 100);

createPondSimulation(THREE, input);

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
});

sensorButton.addEventListener("click", () => {
  if (input.sensorEnabled) {
    input.stopSensor();
    sensorButton.title = "Enable LD2450 sensor input";
    sensorButton.setAttribute("aria-label", "Enable LD2450 sensor input");
    sensorButton.classList.remove("active");
    sensorIcon.className = "fa-solid fa-tower-broadcast text-sm";
    return;
  }

  if (input.startSensor()) {
    sensorButton.title = "Disable LD2450 sensor input";
    sensorButton.setAttribute("aria-label", "Disable LD2450 sensor input");
    sensorButton.classList.add("active");
    sensorIcon.className = "fa-solid fa-tower-broadcast text-sm text-cyan-300";
  }
});

window.addEventListener("beforeunload", () => {
  window.clearInterval(radarPreviewTimer);
  input.stopCamera();
  input.stopSensor();
});
