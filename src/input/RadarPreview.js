const PADDING = 10;

export class RadarPreview {
  constructor(canvas, statusElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.statusElement = statusElement;
  }

  update(sensor) {
    const { ctx, canvas } = this;
    const width = canvas.width;
    const height = canvas.height;
    const plotWidth = width - PADDING * 2;
    const plotHeight = height - PADDING * 2;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(8, 24, 34, 0.94)";
    ctx.fillRect(0, 0, width, height);

    if (!sensor.room) {
      this.setStatus(sensor.enabled ? "Connecting to RoomSense" : "Sensor off");
      ctx.fillStyle = "rgba(226, 232, 240, 0.7)";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(sensor.enabled ? "Connecting..." : "Sensor off", width / 2, height / 2);
      return;
    }

    const room = sensor.room;
    const toCanvas = (x, y) => ({
      x: PADDING + x / room.width * plotWidth,
      y: height - PADDING - y / room.depth * plotHeight
    });

    ctx.fillStyle = "rgba(34, 75, 88, 0.48)";
    ctx.fillRect(PADDING, PADDING, plotWidth, plotHeight);
    ctx.strokeStyle = "rgba(186, 230, 253, 0.62)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PADDING + 0.5, PADDING + 0.5, plotWidth - 1, plotHeight - 1);

    ctx.strokeStyle = "rgba(186, 230, 253, 0.14)";
    ctx.beginPath();
    ctx.moveTo(PADDING + plotWidth / 2, PADDING);
    ctx.lineTo(PADDING + plotWidth / 2, height - PADDING);
    ctx.moveTo(PADDING, PADDING + plotHeight / 2);
    ctx.lineTo(width - PADDING, PADDING + plotHeight / 2);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(PADDING, PADDING, plotWidth, plotHeight);
    ctx.clip();
    for (const radar of sensor.radars) {
      const position = toCanvas(radar.x, radar.y);
      const halfFov = (radar.fov_deg ?? 120) / 2;
      const steps = 20;
      const reach = Math.hypot(room.width, room.depth) * 2;
      ctx.fillStyle = "rgba(34, 211, 238, 0.1)";
      ctx.beginPath();
      ctx.moveTo(position.x, position.y);
      for (let step = 0; step <= steps; step += 1) {
        const angle = (radar.facing_deg - halfFov +
          2 * halfFov * step / steps) * Math.PI / 180;
        const edge = toCanvas(
          radar.x + Math.cos(angle) * reach,
          radar.y + Math.sin(angle) * reach
        );
        ctx.lineTo(edge.x, edge.y);
      }
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.translate(position.x, position.y);
      ctx.rotate(-radar.facing_deg * Math.PI / 180);
      ctx.fillStyle = "#67e8f9";
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(-5, -4.5);
      ctx.lineTo(-5, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    for (const track of sensor.tracks) {
      if (!Number.isFinite(track.nx) || !Number.isFinite(track.ny)) continue;
      const position = toCanvas(track.nx * room.width, track.ny * room.depth);
      ctx.fillStyle = "rgba(103, 232, 249, 0.22)";
      ctx.beginPath();
      ctx.arc(position.x, position.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#a5f3fc";
      ctx.beginPath();
      ctx.arc(position.x, position.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ecfeff";
      ctx.font = "9px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(String(track.slot), position.x + 6, position.y - 5);
    }

    const connected = sensor.socket?.readyState === 1 && sensor.hasHello;
    const status = !sensor.enabled
      ? "Sensor off"
      : sensor.simulated
        ? "Simulated feed ignored"
        : !connected
          ? "Connecting to RoomSense"
          : sensor.stale
            ? "No live radar data"
            : `${sensor.tracks.length} track${sensor.tracks.length === 1 ? "" : "s"}`;
    this.setStatus(status);
  }

  setStatus(message) {
    if (this.statusElement && this.statusElement.textContent !== message) {
      this.statusElement.textContent = message;
    }
  }
}
