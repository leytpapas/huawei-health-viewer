export function lowerBound(points, timestamp) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (points[mid][0] < timestamp) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function selectedRange(range, left, width, startX, endX) {
  const first = Math.max(left, Math.min(left + width, Math.min(startX, endX)));
  const last = Math.max(left, Math.min(left + width, Math.max(startX, endX)));
  if (last - first < 5) return null;
  const duration = range[1] - range[0];
  const start = Math.max(range[0], Math.ceil(range[0] + (first - left) / width * duration));
  const end = Math.min(range[1], Math.floor(range[0] + (last - left) / width * duration) + 1);
  return end > start ? [start, end] : null;
}

export function nearestPoint(points, range, geometry, x, y, radius = 12) {
  const { left, top, width, height, min, max } = geometry;
  if (x < left || x > left + width || y < top || y > top + height) return null;
  const duration = range[1] - range[0];
  const from = Math.max(range[0], range[0] + (x - radius - left) / width * duration);
  const to = Math.min(range[1], range[0] + (x + radius - left) / width * duration);
  let best = null;
  let bestDistance = radius * radius;
  for (let i = lowerBound(points, from); i < points.length && points[i][0] <= to && points[i][0] < range[1]; i++) {
    const [timestamp, value] = points[i];
    const px = left + (timestamp - range[0]) / duration * width;
    const py = top + (max - value) / (max - min) * height;
    const distance = (px - x) ** 2 + (py - y) ** 2;
    if (distance <= bestDistance) {
      best = { timestamp, value, x: px, y: py };
      bestDistance = distance;
    }
  }
  return best;
}
