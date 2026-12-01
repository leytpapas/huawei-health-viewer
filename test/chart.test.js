import test from "node:test";
import assert from "node:assert/strict";
import { lowerBound, nearestPoint, selectedRange } from "../src/chart.js";

test("selection zooms in either direction and clips to the chart", () => {
  const range = [0, 1000];
  assert.deepEqual(selectedRange(range, 50, 100, 75, 125), [250, 751]);
  assert.deepEqual(selectedRange(range, 50, 100, 125, 75), [250, 751]);
  assert.deepEqual(selectedRange(range, 50, 100, 75, 200), [250, 1000]);
  assert.equal(selectedRange(range, 50, 100, 75, 79), null);
});

test("nearest point uses actual observations and respects distance and viewport", () => {
  const points = [[100, 20], [100, 80], [500, 60], [900, 50]];
  const geometry = { left: 10, top: 10, width: 100, height: 100, min: 0, max: 100 };
  assert.equal(lowerBound(points, 100), 0);
  assert.equal(lowerBound(points, 101), 2);
  assert.deepEqual(nearestPoint(points, [0, 1000], geometry, 20, 30), {
    timestamp: 100, value: 80, x: 20, y: 30,
  });
  assert.equal(nearestPoint(points, [0, 1000], geometry, 20, 60), null);
  assert.equal(nearestPoint(points, [500, 1000], geometry, 9, 50), null);
  assert.equal(nearestPoint(points, [0, 100], geometry, 110, 30), null);
});
