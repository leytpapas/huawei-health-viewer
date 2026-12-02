import { lowerBound, nearestPoint, selectedRange } from "./chart.js";
import { formatElapsed } from "./comparison.js";

const MAX_LINE_GAP = 5 * 60000;

export class ChartView {
  constructor({ canvas, empty, tooltip, selection, feedback, reset }) {
    Object.assign(this, { canvas, empty, tooltip, selection, feedback, reset });
    this.layers = [];
    this.geometry = null;
    this.drag = null;
    this.focus = null;
    this.options = { lines: false, trend: true, interval: 1 };
    canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
    canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
    canvas.addEventListener("pointerup", (event) => this.pointerUp(event));
    canvas.addEventListener("pointercancel", () => { this.drag = null; selection.hidden = true; });
    canvas.addEventListener("pointerleave", () => { if (!this.drag) tooltip.hidden = true; });
    canvas.addEventListener("blur", () => { tooltip.hidden = true; });
    canvas.addEventListener("keydown", (event) => this.keyDown(event));
    reset.addEventListener("click", () => this.resetZoom());
  }

  clearInteraction() {
    this.drag = null;
    this.focus = null;
    this.tooltip.hidden = true;
    this.selection.hidden = true;
    this.feedback.textContent = "";
  }

  setData(layers, metric, options, resetZoom = true) {
    this.layers = layers.filter((layer) => layer.visible !== false);
    this.allHidden = layers.length > 0 && this.layers.length === 0;
    this.metric = metric;
    this.options = options;
    const duration = Math.max(0, ...this.layers.map((layer) => layer.duration));
    this.fullRange = [0, duration];
    if (resetZoom || !this.viewRange) {
      this.viewRange = [...this.fullRange];
      this.clearInteraction();
    }
    this.render();
  }

  resetZoom() {
    this.clearInteraction();
    this.viewRange = [...this.fullRange];
    this.render();
  }

  render() {
    const hasPoints = this.layers.some((layer) => layer.points.length);
    this.canvas.hidden = !hasPoints;
    this.empty.hidden = hasPoints;
    this.empty.textContent = this.allHidden
      ? "All periods are hidden. Show a period to view its graph."
      : "No readings for this measurement in the selected periods.";
    this.reset.disabled = !hasPoints || (this.viewRange[0] === this.fullRange[0] && this.viewRange[1] === this.fullRange[1]);
    this.geometry = null;
    if (!hasPoints) return;

    const width = this.canvas.clientWidth;
    const height = 300;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = width * ratio;
    this.canvas.height = height * ratio;
    const ctx = this.canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    const left = 55, right = 18, top = 14, bottom = 40;
    const plotWidth = width - left - right, plotHeight = height - top - bottom;
    const [start, end] = this.viewRange;
    let min = Infinity, max = -Infinity, visible = 0;
    for (const layer of this.layers) {
      const first = lowerBound(layer.points, start);
      const last = lowerBound(layer.points, end);
      visible += last - first;
      for (let i = first; i < last; i++) {
        min = Math.min(min, layer.points[i][1]);
        max = Math.max(max, layer.points[i][1]);
      }
    }
    if (!visible) {
      this.feedback.textContent = "No readings in the visible interval. Reset the zoom.";
      return;
    }
    const padding = (max - min) * 0.1 || Math.max(1, Math.abs(max) * 0.1);
    min -= padding;
    max += padding;
    this.geometry = { left, top, width: plotWidth, height: plotHeight, min, max };
    const x = (time) => left + (time - start) / (end - start) * plotWidth;
    const y = (value) => top + (max - value) / (max - min) * plotHeight;
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillStyle = "#71838a";
    ctx.textAlign = "right";
    ctx.strokeStyle = "#e8eeee";
    for (let i = 0; i <= 4; i++) {
      const value = min + (max - min) * i / 4;
      const py = y(value);
      ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(width - right, py); ctx.stroke();
      ctx.fillText(Number(value.toFixed(1)).toString(), left - 9, py + 4);
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(left, top, plotWidth, plotHeight); ctx.clip();
    for (const layer of this.layers) {
      const first = lowerBound(layer.points, start);
      const last = lowerBound(layer.points, end);
      ctx.strokeStyle = layer.color;
      ctx.fillStyle = layer.color;
      ctx.lineWidth = 1.5;
      if (this.options.trend && layer.trend.length) {
        ctx.save();
        ctx.globalAlpha = 0.7;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        const firstTrend = lowerBound(layer.trend, start);
        const lastTrend = lowerBound(layer.trend, end);
        let previous = null;
        const trendBuckets = new Map();
        for (let i = firstTrend; i < lastTrend; i++) {
          const [time, value] = layer.trend[i];
          const gap = this.options.mode === "readings" ? MAX_LINE_GAP : this.options.interval * 120000;
          if (previous === null || time - previous > gap) ctx.moveTo(x(time), y(value));
          else ctx.lineTo(x(time), y(value));
          const pixel = Math.floor(x(time) - left);
          const bucket = trendBuckets.get(pixel);
          if (bucket) { bucket[0] = Math.min(bucket[0], value); bucket[1] = Math.max(bucket[1], value); }
          else trendBuckets.set(pixel, [value, value]);
          previous = time;
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        for (const [pixel, [low, high]] of trendBuckets) {
          ctx.strokeRect(left + pixel - 2, y(low) - 2, 4, 4);
          if (high !== low) ctx.strokeRect(left + pixel - 2, y(high) - 2, 4, 4);
        }
        ctx.restore();
      }
      if (this.options.lines) {
        ctx.beginPath();
        let previous = null;
        for (let i = first; i < last; i++) {
          const [time, value] = layer.points[i];
          if (previous === null || time - previous > MAX_LINE_GAP) ctx.moveTo(x(time), y(value));
          else ctx.lineTo(x(time), y(value));
          previous = time;
        }
        ctx.stroke();
      }
      const buckets = new Map();
      for (let i = first; i < last; i++) {
        const [time, value] = layer.points[i];
        const pixel = Math.min(Math.floor(plotWidth - 1), Math.floor(x(time) - left));
        const bucket = buckets.get(pixel);
        if (bucket) { bucket[0] = Math.min(bucket[0], value); bucket[1] = Math.max(bucket[1], value); }
        else buckets.set(pixel, [value, value]);
      }
      for (const [pixel, [low, high]] of buckets) {
        const px = left + pixel;
        ctx.beginPath(); ctx.moveTo(px, y(low)); ctx.lineTo(px, y(high)); ctx.stroke();
        ctx.fillRect(px - 1.5, y(low) - 1.5, 3, 3);
      }
    }
    ctx.restore();
    ctx.fillStyle = "#71838a";
    ctx.textAlign = "left";
    ctx.fillText(this.axisLabel(start), left, height - 12);
    ctx.textAlign = "right";
    ctx.fillText(this.axisLabel(end - 1), width - right, height - 12);
    this.canvas.setAttribute("aria-label", `${this.metric.label}, ${visible} raw readings in the visible interval`);
  }

  axisLabel(elapsed) {
    if (this.layers.length !== 1) return formatElapsed(elapsed);
    const iso = new Date(this.layers[0].startTime + elapsed).toISOString();
    const duration = this.viewRange[1] - this.viewRange[0];
    return duration >= 2 * 86400000 ? iso.slice(0, 10) : iso.slice(0, duration < 300000 ? 19 : 16).replace("T", " ");
  }

  position(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  showPoint(layer, point) {
    this.tooltip.querySelector("#tooltip-value").textContent = `${layer.name}: ${point.value}${this.metric.unit ? ` ${this.metric.unit}` : ""}`;
    this.tooltip.querySelector("#tooltip-time").textContent = `${new Date(layer.startTime + point.timestamp).toISOString().replace("T", " ").replace("Z", "")} UTC`;
    this.tooltip.hidden = false;
    this.tooltip.style.left = `${Math.max(0, Math.min(this.canvas.clientWidth - this.tooltip.offsetWidth, point.x + 12))}px`;
    this.tooltip.style.top = `${Math.max(0, Math.min(this.canvas.clientHeight - this.tooltip.offsetHeight, point.y - this.tooltip.offsetHeight - 8))}px`;
  }

  showNearest(event) {
    if (!this.geometry) return;
    const { x, y } = this.position(event);
    let best = null;
    for (const layer of this.layers) {
      const point = nearestPoint(layer.points, this.viewRange, this.geometry, x, y);
      if (!point) continue;
      const distance = (point.x - x) ** 2 + (point.y - y) ** 2;
      if (!best || distance <= best.distance) best = { layer, point, distance };
    }
    if (best) this.showPoint(best.layer, best.point);
    else this.tooltip.hidden = true;
  }

  pointerDown(event) {
    if (!this.geometry || (event.pointerType === "mouse" && event.button !== 0)) return;
    const { x, y } = this.position(event);
    const g = this.geometry;
    if (x < g.left || x > g.left + g.width || y < g.top || y > g.top + g.height) return;
    this.drag = { pointerId: event.pointerId, startX: x };
    this.focus = null;
    this.tooltip.hidden = true;
    this.feedback.textContent = "";
    this.canvas.setPointerCapture(event.pointerId);
  }

  pointerMove(event) {
    if (this.drag?.pointerId === event.pointerId) {
      const { x } = this.position(event);
      const g = this.geometry;
      const end = Math.max(g.left, Math.min(g.left + g.width, x));
      this.selection.hidden = false;
      this.selection.style.left = `${Math.min(this.drag.startX, end)}px`;
      this.selection.style.top = `${g.top}px`;
      this.selection.style.width = `${Math.abs(this.drag.startX - end)}px`;
      this.selection.style.height = `${g.height}px`;
    } else if (!this.drag && event.pointerType !== "touch") this.showNearest(event);
  }

  pointerUp(event) {
    if (this.drag?.pointerId !== event.pointerId) return;
    const { x } = this.position(event);
    const next = selectedRange(this.viewRange, this.geometry.left, this.geometry.width, this.drag.startX, x);
    this.drag = null;
    this.selection.hidden = true;
    if (!next) return this.showNearest(event);
    if (!this.layers.some((layer) => lowerBound(layer.points, next[0]) < lowerBound(layer.points, next[1]))) {
      this.feedback.textContent = "No readings in that area. Select another interval.";
      return;
    }
    this.viewRange = next;
    this.render();
  }

  showFocus() {
    const layer = this.layers.find((item) => item.id === this.focus.id);
    if (!layer) return;
    const [timestamp, value] = layer.points[this.focus.index];
    const g = this.geometry;
    const x = g.left + (timestamp - this.viewRange[0]) / (this.viewRange[1] - this.viewRange[0]) * g.width;
    const y = g.top + (g.max - value) / (g.max - g.min) * g.height;
    this.showPoint(layer, { timestamp, value, x, y });
    this.feedback.textContent = `${this.tooltip.querySelector("#tooltip-value").textContent}, ${this.tooltip.querySelector("#tooltip-time").textContent}`;
  }

  stepFocus(direction) {
    const currentLayer = this.focus && this.layers.find((layer) => layer.id === this.focus.id);
    const currentTime = currentLayer ? currentLayer.points[this.focus.index][0] : null;
    const compare = (a, b) => a.time - b.time || a.id - b.id || a.index - b.index;
    const current = currentLayer ? { time: currentTime, id: this.focus.id, index: this.focus.index } : null;
    let best = null;
    for (const layer of this.layers) {
      let index = current === null
        ? (direction > 0 ? lowerBound(layer.points, this.viewRange[0]) : lowerBound(layer.points, this.viewRange[1]) - 1)
        : (direction > 0 ? lowerBound(layer.points, currentTime) : lowerBound(layer.points, currentTime + 1) - 1);
      while (index >= 0 && index < layer.points.length && current &&
        compare({ time: layer.points[index][0], id: layer.id, index }, current) * direction <= 0) index += direction;
      if (index < 0 || index >= layer.points.length) continue;
      const candidate = { time: layer.points[index][0], id: layer.id, index };
      if (candidate.time < this.viewRange[0] || candidate.time >= this.viewRange[1]) continue;
      if (!best || compare(candidate, best) * direction < 0) best = candidate;
    }
    if (best) this.focus = best;
    if (this.focus) this.showFocus();
  }

  keyDown(event) {
    if (!this.geometry) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      this.stepFocus(event.key === "ArrowLeft" ? -1 : 1);
    } else if (["+", "=", "-", "_"].includes(event.key)) {
      event.preventDefault();
      if (!this.focus) this.stepFocus(1);
      if (!this.focus) return;
      const layer = this.layers.find((item) => item.id === this.focus.id);
      const zoomIn = event.key === "+" || event.key === "=";
      const duration = this.viewRange[1] - this.viewRange[0];
      const total = this.fullRange[1] - this.fullRange[0];
      const span = zoomIn ? Math.max(1, Math.ceil(duration / 2)) : Math.min(total, duration * 2);
      const limit = zoomIn ? this.viewRange : this.fullRange;
      const start = Math.max(limit[0], Math.min(limit[1] - span, layer.points[this.focus.index][0] - Math.floor(span / 2)));
      this.viewRange = [start, start + span];
      this.render();
      this.showFocus();
    }
  }

  exportImage() {
    if (!this.geometry) return Promise.reject(new Error("No chart is available to export"));
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(850, this.canvas.clientWidth);
    const height = 300 + 100 + this.layers.length * 22;
    const output = document.createElement("canvas");
    output.width = width * ratio;
    output.height = height * ratio;
    const ctx = output.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#172f39"; ctx.font = "bold 16px system-ui, sans-serif";
    ctx.fillText(`${this.metric.label} (${this.metric.unit || "value"})`, 12, 24);
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillText(this.layers.length > 1 ? "Aligned by elapsed time from each period start (UTC)" : "Measurement time in UTC", 12, 44);
    ctx.drawImage(this.canvas, 0, 52, width, 300);
    this.layers.forEach((layer, index) => {
      const y = 370 + index * 22;
      ctx.fillStyle = layer.color; ctx.fillRect(12, y - 9, 12, 12);
      ctx.fillStyle = "#172f39";
      ctx.fillText(`${layer.name}: ${layer.start} ${layer.startClock || "00:00:00"} to ${layer.end} ${layer.endClock || "23:59:59.999"} UTC`, 32, y);
    });
    ctx.fillStyle = "#647d78";
    const trend = this.options.mode === "readings" ? `${this.options.interval}-reading` : `${this.options.interval}-minute`;
    ctx.fillText(`Raw points${this.options.lines ? " with lines (gaps over 5 min omitted)" : ""}${this.options.trend ? `; dashed ${trend} median trend` : ""}`, 12, 390 + this.layers.length * 22);
    return new Promise((resolve, reject) => {
      output.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not create the chart image")), "image/png");
    });
  }
}
