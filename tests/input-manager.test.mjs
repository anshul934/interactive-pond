import assert from "node:assert/strict";
import test from "node:test";

import { InputManager } from "../src/input/InputManager.js";

function mapTrack(track) {
  const canvas = {
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 })
  };
  const input = new InputManager(canvas, null, null, null);
  input.pointer.read = () => ({ active: false });
  input.sensorEnabled = true;
  input.sensor.read = () => ({ active: true, tracks: [track] });
  input.setSensorMirrored(false);
  return input.update().visitors[0];
}

test("uses calibrated projector coordinates when present", () => {
  const visitor = mapTrack({ slot: 0, nx: 0.9, ny: 0.1, px: 0.25, py: 0.75 });

  assert.equal(visitor.x, 60);
  assert.equal(visitor.y, 45);
});

test("falls back to room-normalized coordinates without projection data", () => {
  const visitor = mapTrack({ slot: 0, nx: 0.8, ny: 0.2 });

  assert.equal(visitor.x, 170);
  assert.equal(visitor.y, 100);
});
