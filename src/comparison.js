import { utcDate } from "./health.js";

const DAY = 86400000;

export function correctedEnd(start, end, maximum) {
  if (!start || !end || start <= end) return end;
  if (start >= maximum) return start;
  const next = utcDate(Date.parse(`${start}T00:00:00Z`) + DAY);
  return next <= maximum ? next : start;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(points) {
  if (!points.length) return { count: 0, mean: null, median: null, min: null, max: null };
  let total = 0;
  let min = Infinity;
  let max = -Infinity;
  const values = [];
  for (const [, value] of points) {
    total += value;
    min = Math.min(min, value);
    max = Math.max(max, value);
    values.push(value);
  }
  return { count: points.length, mean: total / points.length, median: median(values), min, max };
}

export function medianTrend(points, interval, duration) {
  if (!Number.isSafeInteger(interval) || interval < 1 || !Number.isSafeInteger(duration) || duration < 1) {
    throw new Error("Invalid trend interval or period duration");
  }
  const result = [];
  let current = -1;
  let values = [];
  const flush = () => {
    if (values.length) result.push([Math.min(duration - 1, current * interval + interval / 2), median(values)]);
  };
  for (const [elapsed, value] of points) {
    const bucket = Math.floor(elapsed / interval);
    if (bucket !== current) {
      flush();
      current = bucket;
      values = [];
    }
    values.push(value);
  }
  flush();
  return result;
}

export function readingMedianTrend(points, count) {
  if (!Number.isInteger(count) || count < 1 || count > 101 || count % 2 !== 1) {
    throw new Error("Reading window must be an odd number from 1 to 101");
  }
  const result = [];
  const half = Math.floor(count / 2);
  let first = 0;
  while (first < points.length) {
    let end = first + 1;
    while (end < points.length && points[end][0] - points[end - 1][0] <= 5 * 60000) end++;
    for (let i = first; i < end; i++) {
      const values = [];
      for (let j = Math.max(first, i - half); j < Math.min(end, i + half + 1); j++) values.push(points[j][1]);
      result.push([points[i][0], median(values)]);
    }
    first = end;
  }
  return result;
}

export function formatElapsed(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  const time = [hours, minutes, remainder].map((value) => String(value).padStart(2, "0")).join(":");
  return days ? `${days}d ${time}` : time;
}
