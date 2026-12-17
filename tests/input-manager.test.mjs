import assert from "node:assert/strict";
import test from "node:test";

import { InputManager } from "../src/input/InputManager.js";

function createInputManager() {
  const canvas = {
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 })
  };
  const input = new InputManager(canvas, null, null, null);
  input.pointer.read = () => ({ active: false });
  input.sensorEnabled = true;
  let tracks = [];
  input.sensor.read = () => ({ active: true, tracks });
  input.setSensorMirrored(false);
  return {
    input,
    setTracks: nextTracks => { tracks = nextTracks; }
  };
}

function mapTrack(track) {
  const { input, setTracks } = createInputManager();
  setTracks([track]);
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

test("treats speeds below 0.11 m/s as still and smooths only those positions", () => {
  const { input, setTracks } = createInputManager();

  setTracks([{ slot: 0, nx: 0.5, ny: 0.5, px: 0.5, py: 0.5, speed: 0.1 }]);
  input.update();

  setTracks([{ slot: 0, nx: 0.5, ny: 0.5, px: 0.6, py: 0.5, speed: 0.1 }]);
  const stillVisitor = input.update().visitors[0];

  assert.equal(stillVisitor.moved, false);
  assert.equal(stillVisitor.x, 114);

  setTracks([{ slot: 0, nx: 0.5, ny: 0.5, px: 0.7, py: 0.5, speed: 0.11 }]);
  const movingVisitor = input.update().visitors[0];

  assert.equal(movingVisitor.moved, true);
  assert.equal(movingVisitor.x, 150);
});

test("keeps position-delta movement detection when radar speed is unavailable", () => {
  const { input, setTracks } = createInputManager();

  setTracks([{ slot: 0, nx: 0.5, ny: 0.5 }]);
  input.update();

  setTracks([{ slot: 0, nx: 0.51, ny: 0.5 }]);
  const visitor = input.update().visitors[0];

  assert.equal(visitor.moved, true);
  assert.equal(visitor.x, 112);
});
