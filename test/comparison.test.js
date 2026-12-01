import test from "node:test";
import assert from "node:assert/strict";
import { correctedEnd, formatElapsed, median, medianTrend, readingMedianTrend, summarize } from "../src/comparison.js";

test("end date follows a later start, constrained to the available maximum", () => {
  assert.equal(correctedEnd("2024-01-03", "2024-01-01", "2024-01-05"), "2024-01-04");
  assert.equal(correctedEnd("2024-01-05", "2024-01-01", "2024-01-05"), "2024-01-05");
  assert.equal(correctedEnd("2024-01-01", "2024-01-01", "2024-01-05"), "2024-01-01");
});

test("median trend preserves raw readings and uses elapsed-time bins", () => {
  const points = [[0, 60], [10000, 200], [20000, 62], [80000, 70], [120000, 90]];
  assert.deepEqual(medianTrend(points, 60000, 125000), [[30000, 62], [90000, 70], [124999, 90]]);
  assert.equal(points[1][1], 200);
  assert.deepEqual(medianTrend(points, 120000, 125000), [[60000, 66], [124999, 90]]);
  assert.deepEqual(medianTrend([], 60000, 125000), []);
  assert.throws(() => medianTrend(points, 0, 125000), /Invalid/);
});

test("statistics use all raw readings without filtering", () => {
  assert.deepEqual(summarize([[0, 60], [1, 200], [2, 62]]), {
    count: 3, mean: 322 / 3, median: 62, min: 60, max: 200,
  });

  assert.deepEqual(summarize([]), { count: 0, mean: null, median: null, min: null, max: null });
  assert.equal(median([9, 1, 2, 4]), 3);
  assert.equal(formatElapsed(90061000), "1d 01:01:01");
});

test("reading-based median is centered, respects gaps, and retains short-window edges", () => {
  const points = [[0, 60], [60000, 62], [120000, 200], [180000, 64], [240000, 66], [700000, 100]];
  assert.deepEqual(readingMedianTrend(points, 5), [
    [0, 62], [60000, 63], [120000, 64], [180000, 65], [240000, 66], [700000, 100],
  ]);
  assert.deepEqual(readingMedianTrend(points, 1), points);
  assert.throws(() => readingMedianTrend(points, 4), /odd number/);
});
