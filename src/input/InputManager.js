import { CameraInput } from "./CameraInput.js";
import { Ld2450SensorInput } from "./Ld2450SensorInput.js";
import { PointerInput } from "./PointerInput.js";

const CAMERA_MOVEMENT_DEADBAND_MIN_PX = 28;
const CAMERA_MOVEMENT_DEADBAND_RATIO = 0.035;
const SENSOR_STILL_SPEED_MPS = 0.11;
const SENSOR_STILL_SMOOTHING = 0.2;

export class InputManager {
  constructor(canvas, videoElement, statusElement, sensorStatusElement, sensorUrl) {
    this.canvas = canvas;
    this.videoElement = videoElement;
    this.statusElement = statusElement;
    this.pointer = new PointerInput(canvas);
    this.camera = null;
    this.cameraEnabled = false;
    this.sensor = new Ld2450SensorInput(sensorStatusElement, sensorUrl);
    this.sensorEnabled = false;
    this.sensorMirrored = true;
    this.sensorPositionsMirrored = true;
    this.previousPosition = null;
    this.previousProvider = null;
    this.cameraPositions = new Map();
    this.cameraMovementAnchors = new Map();
    this.sensorPositions = new Map();
    this.lastCameraVisitorCount = null;
  }

  setSensorMirrored(enabled) {
    if (typeof enabled !== "boolean") {
      throw new TypeError("Sensor mirroring must be enabled or disabled.");
    }
    this.sensorMirrored = enabled;
  }

  async startCamera() {
    if (this.camera?.isReady) {
      this.cameraEnabled = true;
      return true;
    }

    this.camera ??= new CameraInput(this.videoElement, this.statusElement);

    const ready = await this.camera.init();
    this.cameraEnabled = ready;
    this.previousPosition = null;
    this.previousProvider = null;
    this.cameraPositions.clear();
    this.cameraMovementAnchors.clear();
    return ready;
  }

  stopCamera() {
    this.cameraEnabled = false;
    this.camera?.stop();
    this.previousPosition = null;
    this.previousProvider = null;
    this.cameraPositions.clear();
    this.cameraMovementAnchors.clear();
  }

  startSensor() {
    const started = this.sensor.start();
    this.sensorEnabled = started;
    this.previousPosition = null;
    this.previousProvider = null;
    this.sensorPositions.clear();
    return started;
  }

  stopSensor() {
    this.sensorEnabled = false;
    this.sensor.stop();
    this.previousPosition = null;
    this.previousProvider = null;
    this.sensorPositions.clear();
  }

  update() {
    const rect = this.canvas.getBoundingClientRect();
    const pointerState = this.pointer.read();
    let providerState = pointerState;
    let provider = "pointer";
    let visitors = [];

    const sensorState = this.sensorEnabled ? this.sensor.read() : null;
    if (
      sensorState?.active &&
      sensorState.tracks.length > 0 &&
      rect.width &&
      rect.height
    ) {
      const providerChanged = this.previousProvider !== "sensor";
      visitors = sensorState.tracks.map(track => {
        const hasProjection = Number.isFinite(track.px) && Number.isFinite(track.py);
        const sourceX = hasProjection ? track.px : track.nx;
        const sourceY = hasProjection ? track.py : track.ny;
        const sourceNormX = Math.max(0, Math.min(1, sourceX));
        const normX = this.sensorMirrored ? 1 - sourceNormX : sourceNormX;
        const normY = 1 - Math.max(0, Math.min(1, sourceY));
        const rawX = rect.left + normX * rect.width;
        const rawY = rect.top + normY * rect.height;
        const id = `roomsense:ld2450:${track.slot}`;
        const previous = this.sensorPositions.get(id);
        const previousX = previous && this.sensorPositionsMirrored !== this.sensorMirrored
          ? 2 * rect.left + rect.width - previous.x
          : previous?.x;
        const positionDelta = previous
          ? Math.hypot(rawX - previousX, rawY - previous.y)
          : 0;
        const hasRadarSpeed = Number.isFinite(track.speed);
        const isStill = hasRadarSpeed
          ? track.speed < SENSOR_STILL_SPEED_MPS
          : Boolean(previous && positionDelta <= 0.5);
        const moved = providerChanged || !previous || (hasRadarSpeed
          ? track.speed >= SENSOR_STILL_SPEED_MPS
          : positionDelta > 0.5);
        const x = previous && isStill
          ? previousX + (rawX - previousX) * SENSOR_STILL_SMOOTHING
          : rawX;
        const y = previous && isStill
          ? previous.y + (rawY - previous.y) * SENSOR_STILL_SMOOTHING
          : rawY;
        const speed = previous ? Math.hypot(x - previousX, y - previous.y) : 0;

        this.sensorPositions.set(id, { x, y });
        return {
          id,
          x,
          y,
          active: true,
          moved,
          speed,
          action: false,
          source: "ld2450"
        };
      });
      this.sensorPositionsMirrored = this.sensorMirrored;

      const activeIds = new Set(visitors.map(visitor => visitor.id));
      for (const id of this.sensorPositions.keys()) {
        if (!activeIds.has(id)) this.sensorPositions.delete(id);
      }

      const primaryVisitor = visitors[0];
      providerState = {
        normX: (primaryVisitor.x - rect.left) / rect.width,
        normY: (primaryVisitor.y - rect.top) / rect.height,
        active: true,
        moved: primaryVisitor.moved,
        pressed: false
      };
      provider = "sensor";
      this.cameraPositions.clear();
      this.cameraMovementAnchors.clear();
      this.lastCameraVisitorCount = null;
    } else {
      this.sensorPositions.clear();
    }

    if (provider !== "sensor" && this.cameraEnabled && this.camera) {
      this.camera.update();
      const cameraVisitors = this.camera.getVisitors()
        .filter(visitor => visitor.active);
      if (cameraVisitors.length !== this.lastCameraVisitorCount) {
        this.lastCameraVisitorCount = cameraVisitors.length;
        if (this.statusElement) {
          this.statusElement.textContent = cameraVisitors.length
            ? `Camera on (${cameraVisitors.length} hand${cameraVisitors.length === 1 ? "" : "s"})`
            : "Camera on (no hands detected)";
        }
      }
      if (cameraVisitors.length > 0) {
        const providerChanged = this.previousProvider !== "camera";
        const movementThreshold = Math.max(
          CAMERA_MOVEMENT_DEADBAND_MIN_PX,
          Math.min(rect.width, rect.height) * CAMERA_MOVEMENT_DEADBAND_RATIO
        );
        visitors = cameraVisitors.map(visitor => {
          const x = rect.left + visitor.normX * rect.width;
          const y = rect.top + visitor.normY * rect.height;
          const palmLandmarks = [0, 5, 9, 13, 17]
            .map(index => visitor.landmarks?.[index])
            .filter(Boolean);
          const motionX = palmLandmarks.length
            ? rect.left + palmLandmarks.reduce((sum, point) => sum + point.x, 0) /
              palmLandmarks.length * rect.width
            : x;
          const motionY = palmLandmarks.length
            ? rect.top + palmLandmarks.reduce((sum, point) => sum + point.y, 0) /
              palmLandmarks.length * rect.height
            : y;
          const previous = this.cameraPositions.get(visitor.id);
          let anchor = this.cameraMovementAnchors.get(visitor.id);
          let moved = providerChanged || !previous;
          let speed = previous ? Math.hypot(motionX - previous.x, motionY - previous.y) : 0;

          if (!anchor || providerChanged) {
            anchor = { x: motionX, y: motionY };
          } else if (Math.hypot(motionX - anchor.x, motionY - anchor.y) >= movementThreshold) {
            moved = true;
            speed = Math.hypot(motionX - anchor.x, motionY - anchor.y);
            anchor = { x: motionX, y: motionY };
          }

          this.cameraPositions.set(visitor.id, { x: motionX, y: motionY });
          this.cameraMovementAnchors.set(visitor.id, anchor);
          return {
            id: visitor.id,
            x,
            y,
            landmarks: visitor.landmarks,
            depth: visitor.depth,
            dipped: visitor.dipped,
            active: true,
            moved,
            speed,
            action: visitor.isClicked
          };
        });

        const activeIds = new Set(cameraVisitors.map(visitor => visitor.id));
        for (const id of this.cameraPositions.keys()) {
          if (!activeIds.has(id)) {
            this.cameraPositions.delete(id);
            this.cameraMovementAnchors.delete(id);
          }
        }

        const primaryVisitor = visitors[0];
        providerState = {
          normX: cameraVisitors[0].normX,
          normY: cameraVisitors[0].normY,
          active: true,
          moved: primaryVisitor.moved,
          pressed: visitors.some(visitor => visitor.action)
        };
        provider = "camera";
      }
    }

    if (!providerState.active || !rect.width || !rect.height) {
      this.previousPosition = null;
      this.previousProvider = null;
      return {
        x: 0,
        y: 0,
        speed: 0,
        active: false,
        moved: false,
        action: false,
        visitors: []
      };
    }

    const x = rect.left + providerState.normX * rect.width;
    const y = rect.top + providerState.normY * rect.height;
    const dx = this.previousPosition ? x - this.previousPosition.x : 0;
    const dy = this.previousPosition ? y - this.previousPosition.y : 0;
    const providerChanged = this.previousProvider !== provider;
    let moved = providerState.moved || providerChanged;
    let speed = Math.hypot(dx, dy);

    if (provider === "pointer") {
      this.sensorPositions.clear();
      this.cameraPositions.clear();
      this.cameraMovementAnchors.clear();
      this.lastCameraVisitorCount = null;
      visitors = [{
        id: "pointer",
        x,
        y,
        active: true,
        moved,
        speed,
        action: providerState.pressed
      }];
    }

    this.previousPosition = { x, y };
    this.previousProvider = provider;

    return {
      x,
      y,
      speed,
      active: true,
      moved,
      action: providerState.pressed,
      visitors
    };
  }
}
