const ROOM_SENSE_URL = "ws://127.0.0.1:8765";
const MIN_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 5000;
const STALE_AFTER_MS = 1500;

export class Ld2450SensorInput {
  constructor(statusElement, url = ROOM_SENSE_URL) {
    this.statusElement = statusElement;
    this.url = url;
    this.enabled = false;
    this.room = null;
    this.radars = [];
    this.tracks = [];
    this.socket = null;
    this.reconnectTimer = null;
    this.reconnectDelay = MIN_RECONNECT_DELAY_MS;
    this.hasHello = false;
    this.simulated = false;
    this.lastStateAt = 0;
    this.stale = false;
  }

  start() {
    if (this.enabled) return true;
    this.enabled = true;
    this.reconnectDelay = MIN_RECONNECT_DELAY_MS;
    this.setStatus("Connecting to RoomSense...");
    this.connect();
    return true;
  }

  stop() {
    this.enabled = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.hasHello = false;
    this.simulated = false;
    this.lastStateAt = 0;
    this.stale = false;
    this.tracks = [];
    if (socket) socket.close();
    this.setStatus("Sensor off");
  }

  connect() {
    if (!this.enabled || this.socket) return;

    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch (error) {
      console.error("[RoomSense] WebSocket connection failed:", error);
      this.setStatus(`RoomSense unavailable: ${error.message}`);
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.reconnectDelay = MIN_RECONNECT_DELAY_MS;
      this.setStatus("Connected; waiting for RoomSense data");
    };
    socket.onmessage = event => {
      if (this.socket !== socket) return;
      this.handleMessage(event.data);
    };
    socket.onerror = error => {
      if (this.socket !== socket) return;
      console.error("[RoomSense] WebSocket error:", error);
      this.setStatus("RoomSense connection error; retrying...");
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.hasHello = false;
      this.simulated = false;
      this.lastStateAt = 0;
      this.tracks = [];
      if (this.enabled) {
        this.setStatus("RoomSense disconnected; retrying...");
        this.scheduleReconnect();
      }
    };
  }

  handleMessage(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch (error) {
      console.error("[RoomSense] Invalid WebSocket JSON:", error);
      this.tracks = [];
      this.setStatus("Invalid data from RoomSense");
      return;
    }

    if (message?.type === "hello") {
      const width = message.room?.width;
      const depth = message.room?.depth;
      if (!Number.isFinite(width) || width <= 0 ||
          !Number.isFinite(depth) || depth <= 0) {
        this.hasHello = false;
        this.tracks = [];
        this.setStatus("RoomSense sent invalid room dimensions");
        console.error("[RoomSense] Hello message has invalid room dimensions:", message);
        return;
      }

      this.room = { width, depth };
      this.radars = Array.isArray(message.radars)
        ? message.radars.filter(radar =>
          Number.isFinite(radar?.x) && Number.isFinite(radar?.y) &&
          Number.isFinite(radar?.facing_deg)
        )
        : [];
      this.hasHello = true;
      this.simulated = message.simulated === true;
      this.tracks = [];
      this.lastStateAt = performance.now();
      this.stale = false;
      this.setStatus(this.simulated
        ? "RoomSense is simulated; start it without --simulate"
        : "RoomSense connected; waiting for LD2450 tracks");
      return;
    }

    if (message?.type !== "state" || !this.hasHello) return;
    if (this.simulated) return;
    if (!Array.isArray(message.tracks)) {
      this.tracks = [];
      this.setStatus("RoomSense sent invalid track data");
      console.error("[RoomSense] State message has no tracks array:", message);
      return;
    }

    let invalidTrackCount = 0;
    this.tracks = message.tracks.filter(track => {
      const valid = Number.isInteger(track?.slot) && track.slot >= 0 &&
        Number.isFinite(track.nx) && Number.isFinite(track.ny) &&
        Number.isFinite(track.x) && Number.isFinite(track.y) &&
        Number.isFinite(track.confidence) && track.confidence >= 0 &&
        track.confidence <= 1;
      if (!valid) invalidTrackCount += 1;
      return valid && track.confidence > 0;
    });
    this.lastStateAt = performance.now();
    this.stale = false;
    if (invalidTrackCount) {
      console.error(`[RoomSense] Ignored ${invalidTrackCount} malformed track(s).`);
      this.setStatus(`RoomSense sent invalid tracks; ignored ${invalidTrackCount}`);
    } else {
      this.setStatus(this.tracks.length
        ? `LD2450 connected (${this.tracks.length} track${this.tracks.length === 1 ? "" : "s"})`
        : "LD2450 connected (no tracks)");
    }
  }

  scheduleReconnect() {
    if (!this.enabled || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  read(now = performance.now()) {
    if (this.enabled && !this.simulated && this.lastStateAt &&
        now - this.lastStateAt > STALE_AFTER_MS) {
      this.tracks = [];
      if (!this.stale) this.setStatus("No live RoomSense data; check COM4 and the radar");
      this.stale = true;
    }

    return {
      active: Boolean(
        this.enabled && this.socket?.readyState === 1 && this.hasHello &&
        !this.simulated && !this.stale && this.tracks.length
      ),
      room: this.room,
      tracks: this.tracks
    };
  }

  setStatus(message) {
    if (this.statusElement && this.statusElement.textContent !== message) {
      this.statusElement.textContent = message;
    }
  }
}
