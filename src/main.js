import "./style.css";
import { METRICS, rangeTimestamps } from "./health.js";
import { lowerBound, nearestPoint, selectedRange } from "./chart.js";

const $ = (selector) => document.querySelector(selector);
const fileInput = $("#zip-file");
const dropzone = $("#dropzone");
const status = $("#status");
const workspace = $("#workspace");
const startInput = $("#start-date");
const endInput = $("#end-date");
const metricInput = $("#metric");
const download = $("#download");
const canvas = $("#chart");
const resetZoom = $("#reset-zoom");
const tooltip = $("#chart-tooltip");
const selection = $("#chart-selection");
let worker;
let bounds;
let request = 0;
let currentPoints = [];
let currentRange;
let viewRange;
let geometry;
let drag;
let keyboardIndex = null;
let rangeCount = 0;
let rangePending = false;
let downloadBusy = false;

for (const [index, metric] of METRICS.entries()) {
  metricInput.add(new Option(metric.label, index));
}

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function updateDownloadState() {
  download.disabled = downloadBusy || rangePending || !rangeCount;
}

function clearInteraction() {
  drag = null;
  keyboardIndex = null;
  tooltip.hidden = true;
  selection.hidden = true;
  $("#chart-feedback").textContent = "";
}

function loadFile(file) {
  if (!file) return;
  worker?.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => handleMessage(data);
  worker.onerror = (event) => {
    setStatus(`Processing failed: ${event.message || "worker error"}`, true);
    workspace.hidden = true;
    worker.terminate();
  };
  bounds = null;
  workspace.hidden = true;
  currentPoints = [];
  downloadBusy = false;
  rangePending = false;
  rangeCount = 0;
  clearInteraction();
  setStatus(`Reading ${file.name} locally…`);
  worker.postMessage({ type: "load", file });
}

function handleMessage(data) {
  if (data.type === "progress") {
    setStatus(data.message);
  } else if (data.type === "loaded") {
    bounds = data.bounds;
    for (const input of [startInput, endInput]) {
      input.min = bounds[0];
      input.max = bounds[1];
    }
    startInput.value = bounds[0];
    endInput.value = bounds[1];
    metricInput.value = "0";
    $("#data-summary").textContent = `${data.count.toLocaleString()} time-series rows · ${data.files} health data files · ${bounds[0]} to ${bounds[1]} UTC`;
    setStatus("Export ready. All processing is local.");
    workspace.hidden = false;
    updateRange();
  } else if (data.type === "range") {
    if (data.request !== request) return;
    currentPoints = data.points;
    const metric = METRICS[Number(metricInput.value)];
    $("#chart-title").textContent = metric.label;
    $("#chart-unit").textContent = metric.unit || "value";
    $("#chart-summary").textContent = `${data.points.length.toLocaleString()} readings · ${data.count.toLocaleString()} time-series rows`;
    $("#range-message").textContent = data.count ? "" : "No measurements in this date range.";
    rangeCount = data.count;
    rangePending = false;
    updateDownloadState();
    drawChart();
  } else if (data.type === "download") {
    const url = URL.createObjectURL(data.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `health_timeseries_${data.start}_${data.end}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    downloadBusy = false;
    updateDownloadState();
    download.firstChild.textContent = "Download Excel ";
    setStatus(`Downloaded ${data.count.toLocaleString()} time-series rows.`);
  } else if (data.type === "error") {
    if (data.operation === "range" && data.request !== request) return;
    if (data.operation === "download") downloadBusy = false;
    if (data.operation === "range") {
      rangePending = false;
      rangeCount = 0;
    }
    updateDownloadState();
    download.firstChild.textContent = "Download Excel ";
    if (data.operation === "load") workspace.hidden = true;
    setStatus(data.message, true);
  }
}

function updateRange() {
  if (!worker || !bounds) return;
  request++;
  clearInteraction();
  resetZoom.disabled = true;
  currentPoints = [];
  geometry = null;
  rangeCount = 0;
  rangePending = true;
  updateDownloadState();
  try {
    currentRange = rangeTimestamps(startInput.value, endInput.value, bounds);
    viewRange = [...currentRange];
    $("#range-message").textContent = "Updating chart…";
    $("#chart").hidden = true;
    $("#empty-chart").hidden = false;
    $("#empty-chart").textContent = "Updating chart…";
    worker.postMessage({
      type: "range", start: startInput.value, end: endInput.value,
      metric: Number(metricInput.value), request,
    });
  } catch (error) {
    currentPoints = [];
    $("#range-message").textContent = error.message;
    $("#chart-summary").textContent = "";
    $("#empty-chart").hidden = false;
    $("#empty-chart").textContent = "Choose a valid date range.";
    $("#chart").hidden = true;
    rangePending = false;
    updateDownloadState();
  }
}

function axisLabel(timestamp, duration) {
  const iso = new Date(timestamp).toISOString();
  if (duration >= 2 * 86400000) return iso.slice(0, 10);
  return iso.slice(0, duration < 300000 ? 19 : 16).replace("T", " ");
}

function drawChart() {
  const empty = $("#empty-chart");
  canvas.hidden = currentPoints.length === 0;
  empty.hidden = currentPoints.length !== 0;
  empty.textContent = "No readings for this measurement in the selected range.";
  if (!currentPoints.length) return;
  const width = canvas.clientWidth;
  const height = 300;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const left = 55, right = 18, top = 14, bottom = 40;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const first = lowerBound(currentPoints, viewRange[0]);
  const last = lowerBound(currentPoints, viewRange[1]);
  let min = Infinity, max = -Infinity;
  const buckets = new Map();
  for (let i = first; i < last; i++) {
    const [timestamp, value] = currentPoints[i];
    min = Math.min(min, value);
    max = Math.max(max, value);
    const x = Math.min(Math.floor(plotWidth - 1), Math.max(0, Math.floor((timestamp - viewRange[0]) / (viewRange[1] - viewRange[0]) * plotWidth)));
    const bucket = buckets.get(x);
    if (bucket) { bucket[0] = Math.min(bucket[0], value); bucket[1] = Math.max(bucket[1], value); }
    else buckets.set(x, [value, value]);
  }
  const padding = (max - min) * 0.1 || Math.max(1, Math.abs(max) * 0.1);
  min -= padding;
  max += padding;
  geometry = { left, top, width: plotWidth, height: plotHeight, min, max };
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
  ctx.strokeStyle = "#128c7c";
  ctx.fillStyle = "#128c7c";
  ctx.lineWidth = 1.5;
  for (const [x, [low, high]] of buckets) {
    const px = left + x;
    ctx.beginPath(); ctx.moveTo(px, y(low)); ctx.lineTo(px, y(high)); ctx.stroke();
    ctx.fillRect(px - 1.5, y(low) - 1.5, 3, 3);
  }
  ctx.fillStyle = "#71838a";
  ctx.textAlign = "left";
  const duration = viewRange[1] - viewRange[0];
  ctx.fillText(axisLabel(viewRange[0], duration), left, height - 12);
  ctx.textAlign = "right";
  ctx.fillText(axisLabel(viewRange[1] - 1, duration), width - right, height - 12);
  canvas.setAttribute("aria-label", `${METRICS[Number(metricInput.value)].label}, ${last - first} readings in the visible UTC time range`);
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function showPoint(point) {
  const metric = METRICS[Number(metricInput.value)];
  $("#tooltip-value").textContent = `${point.value}${metric.unit ? ` ${metric.unit}` : ""}`;
  $("#tooltip-time").textContent = `${new Date(point.timestamp).toISOString().replace("T", " ").replace("Z", "")} UTC`;
  tooltip.hidden = false;
  tooltip.style.left = `${Math.max(0, Math.min(canvas.clientWidth - tooltip.offsetWidth, point.x + 12))}px`;
  tooltip.style.top = `${Math.max(0, Math.min(canvas.clientHeight - tooltip.offsetHeight, point.y - tooltip.offsetHeight - 8))}px`;
}

function showNearest(event) {
  if (!geometry) return;
  const { x, y } = pointerPosition(event);
  const point = nearestPoint(currentPoints, viewRange, geometry, x, y);
  if (point) showPoint(point);
  else tooltip.hidden = true;
}

function showKeyboardPoint() {
  const [timestamp, value] = currentPoints[keyboardIndex];
  const x = geometry.left + (timestamp - viewRange[0]) / (viewRange[1] - viewRange[0]) * geometry.width;
  const y = geometry.top + (geometry.max - value) / (geometry.max - geometry.min) * geometry.height;
  showPoint({ timestamp, value, x, y });
  $("#chart-feedback").textContent = `${$("#tooltip-value").textContent}, ${$("#tooltip-time").textContent}`;
}

canvas.addEventListener("pointerdown", (event) => {
  if (!geometry || (event.pointerType === "mouse" && event.button !== 0)) return;
  const { x, y } = pointerPosition(event);
  if (x < geometry.left || x > geometry.left + geometry.width || y < geometry.top || y > geometry.top + geometry.height) return;
  drag = { pointerId: event.pointerId, startX: x };
  keyboardIndex = null;
  tooltip.hidden = true;
  $("#chart-feedback").textContent = "";
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (drag?.pointerId === event.pointerId) {
    const { x } = pointerPosition(event);
    const end = Math.max(geometry.left, Math.min(geometry.left + geometry.width, x));
    selection.hidden = false;
    selection.style.left = `${Math.min(drag.startX, end)}px`;
    selection.style.top = `${geometry.top}px`;
    selection.style.width = `${Math.abs(drag.startX - end)}px`;
    selection.style.height = `${geometry.height}px`;
  } else if (!drag && event.pointerType !== "touch") {
    showNearest(event);
  }
});
canvas.addEventListener("pointerup", (event) => {
  if (drag?.pointerId !== event.pointerId) return;
  const { x } = pointerPosition(event);
  const next = selectedRange(viewRange, geometry.left, geometry.width, drag.startX, x);
  drag = null;
  selection.hidden = true;
  if (!next) {
    showNearest(event);
    return;
  }
  if (lowerBound(currentPoints, next[0]) === lowerBound(currentPoints, next[1])) {
    $("#chart-feedback").textContent = "No readings in that area. Select another interval.";
    return;
  }
  viewRange = next;
  resetZoom.disabled = viewRange[0] === currentRange[0] && viewRange[1] === currentRange[1];
  drawChart();
});
canvas.addEventListener("pointercancel", () => { drag = null; selection.hidden = true; });
canvas.addEventListener("pointerleave", () => { if (!drag) tooltip.hidden = true; });
canvas.addEventListener("blur", () => { tooltip.hidden = true; });
canvas.addEventListener("keydown", (event) => {
  if (!geometry || !viewRange) return;
  const first = lowerBound(currentPoints, viewRange[0]);
  const last = lowerBound(currentPoints, viewRange[1]);
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    keyboardIndex = keyboardIndex === null
      ? (direction > 0 ? first : last - 1)
      : Math.max(first, Math.min(last - 1, keyboardIndex + direction));
    showKeyboardPoint();
  } else if (["+", "=", "-", "_"].includes(event.key)) {
    event.preventDefault();
    if (keyboardIndex === null) keyboardIndex = first + Math.floor((last - first) / 2);
    const zoomIn = event.key === "+" || event.key === "=";
    const duration = viewRange[1] - viewRange[0];
    const total = currentRange[1] - currentRange[0];
    const span = zoomIn ? Math.max(1, Math.ceil(duration / 2)) : Math.min(total, duration * 2);
    const limit = zoomIn ? viewRange : currentRange;
    const start = Math.max(limit[0], Math.min(limit[1] - span, currentPoints[keyboardIndex][0] - Math.floor(span / 2)));
    viewRange = [start, start + span];
    resetZoom.disabled = viewRange[0] === currentRange[0] && viewRange[1] === currentRange[1];
    drawChart();
    showKeyboardPoint();
  }
});
resetZoom.addEventListener("click", () => {
  clearInteraction();
  viewRange = [...currentRange];
  resetZoom.disabled = true;
  drawChart();
});

fileInput.addEventListener("change", () => { loadFile(fileInput.files[0]); fileInput.value = ""; });
for (const event of ["dragenter", "dragover"]) dropzone.addEventListener(event, (e) => { e.preventDefault(); dropzone.classList.add("dragging"); });
for (const event of ["dragleave", "drop"]) dropzone.addEventListener(event, (e) => { e.preventDefault(); dropzone.classList.remove("dragging"); });
dropzone.addEventListener("drop", (event) => loadFile(event.dataTransfer.files[0]));
for (const input of [startInput, endInput, metricInput]) input.addEventListener("change", updateRange);
window.addEventListener("resize", () => {
  if (!workspace.hidden && currentPoints.length) {
    clearInteraction();
    drawChart();
  }
});
download.addEventListener("click", () => {
  try {
    rangeTimestamps(startInput.value, endInput.value, bounds);
    downloadBusy = true;
    updateDownloadState();
    download.firstChild.textContent = "Preparing Excel… ";
    setStatus("Preparing Excel locally. Large ranges may take a moment…");
    worker.postMessage({ type: "download", start: startInput.value, end: endInput.value });
  } catch (error) {
    setStatus(error.message, true);
  }
});
