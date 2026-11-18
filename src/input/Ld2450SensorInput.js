const DEFAULT_ROOM = { width: 5, depth: 4 };
const SIMULATED_WALKERS = [
  { slot: 0, phaseX: 0.2, phaseY: 1.1, amplitudeX: 1.6, amplitudeY: 1.1 },
  { slot: 1, phaseX: 2.4, phaseY: 3.2, amplitudeX: 1.25, amplitudeY: 1.3 }
];

export class Ld2450SensorInput {
  constructor(statusElement) {
    this.statusElement = statusElement;
    this.enabled = false;
    this.room = { ...DEFAULT_ROOM };
    this.startedAt = 0;
  }

  start() {
    if (this.enabled) return true;
    this.enabled = true;
    this.startedAt = performance.now();
    this.setStatus("Sensor on (simulated, 2 visitors)");
    return true;
  }

  stop() {
    this.enabled = false;
    this.startedAt = 0;
    this.setStatus("Sensor off");
  }

  read(now = performance.now()) {
    if (!this.enabled) {
      return { active: false, room: this.room, tracks: [] };
    }

    const elapsed = Math.max(0, (now - this.startedAt) / 1000);
    const tracks = SIMULATED_WALKERS.map(walker => ({
      slot: walker.slot,
      x: this.room.width / 2 + walker.amplitudeX * Math.sin(elapsed * 0.32 + walker.phaseX),
      y: this.room.depth / 2 + walker.amplitudeY * Math.sin(elapsed * 0.24 + walker.phaseY)
    }));

    return { active: true, room: this.room, tracks };
  }

  setStatus(message) {
    if (this.statusElement && this.statusElement.textContent !== message) {
      this.statusElement.textContent = message;
    }
  }
}
