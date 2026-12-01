import "./style.css";
import { METRICS, rangeTimestamps } from "./health.js";

const $ = (selector) => document.querySelector(selector);
const fileInput = $("#zip-file");
const dropzone = $("#dropzone");
const status = $("#status");
const workspace = $("#workspace");
const startInput = $("#start-date");
const endInput = $("#end-date");
const metricInput = $("#metric");
const download = $("#download");
let worker;
let bounds;
let request = 0;
let currentPoints = [];
let currentRange;

for (const [index, metric] of METRICS.entries()) {
  metricInput.add(new Option(metric.label, index));
}

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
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
    download.disabled = data.count === 0;
    drawChart();
  } else if (data.type === "download") {
    const url = URL.createObjectURL(data.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `health_timeseries_${data.start}_${data.end}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    download.disabled = false;
    download.firstChild.textContent = "Download Excel ";
    setStatus(`Downloaded ${data.count.toLocaleString()} time-series rows.`);
    updateRange();
  } else if (data.type === "error") {
    if (data.operation === "range" && data.request !== request) return;
    download.disabled = false;
    download.firstChild.textContent = "Download Excel ";
    if (data.operation === "load") workspace.hidden = true;
    setStatus(data.message, true);
  }
}

function updateRange() {
  if (!worker || !bounds) return;
  request++;
  try {
    currentRange = rangeTimestamps(startInput.value, endInput.value, bounds);
    $("#range-message").textContent = "Updating chart…";
    download.disabled = true;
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
    download.disabled = true;
  }
}

function drawChart() {
  const canvas = $("#chart");
  const empty = $("#empty-chart");
  canvas.hidden = currentPoints.length === 0;
  empty.hidden = currentPoints.length !== 0;
  empty.textContent = "No readings for this measurement in the selected range.";
  if (!currentPoints.length) return;
  const width = Math.max(300, canvas.clientWidth);
  const height = 300;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const left = 55, right = 18, top = 14, bottom = 40;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  let min = Infinity, max = -Infinity;
  const buckets = new Map();
  for (const [timestamp, value] of currentPoints) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    const x = Math.min(Math.floor(plotWidth - 1), Math.max(0, Math.floor((timestamp - currentRange[0]) / (currentRange[1] - currentRange[0]) * plotWidth)));
    const bucket = buckets.get(x);
    if (bucket) { bucket[0] = Math.min(bucket[0], value); bucket[1] = Math.max(bucket[1], value); }
    else buckets.set(x, [value, value]);
  }
  const padding = (max - min) * 0.1 || Math.max(1, Math.abs(max) * 0.1);
  min -= padding;
  max += padding;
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
  ctx.fillText(startInput.value, left, height - 12);
  ctx.textAlign = "right";
  ctx.fillText(endInput.value, width - right, height - 12);
  canvas.setAttribute("aria-label", `${METRICS[Number(metricInput.value)].label}, ${currentPoints.length} readings from ${startInput.value} through ${endInput.value} UTC`);
}

fileInput.addEventListener("change", () => { loadFile(fileInput.files[0]); fileInput.value = ""; });
for (const event of ["dragenter", "dragover"]) dropzone.addEventListener(event, (e) => { e.preventDefault(); dropzone.classList.add("dragging"); });
for (const event of ["dragleave", "drop"]) dropzone.addEventListener(event, (e) => { e.preventDefault(); dropzone.classList.remove("dragging"); });
dropzone.addEventListener("drop", (event) => loadFile(event.dataTransfer.files[0]));
for (const input of [startInput, endInput, metricInput]) input.addEventListener("change", updateRange);
window.addEventListener("resize", () => { if (!workspace.hidden) drawChart(); });
download.addEventListener("click", () => {
  try {
    rangeTimestamps(startInput.value, endInput.value, bounds);
    download.disabled = true;
    download.firstChild.textContent = "Preparing Excel… ";
    setStatus("Preparing Excel locally. Large ranges may take a moment…");
    worker.postMessage({ type: "download", start: startInput.value, end: endInput.value });
  } catch (error) {
    setStatus(error.message, true);
  }
});
