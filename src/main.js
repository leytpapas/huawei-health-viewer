import "./style.css";
import { METRICS, rangeTimestamps } from "./health.js";
import { correctedEnd } from "./comparison.js";
import { ChartView } from "./chart-view.js";
import { readDescriptions } from "./descriptions.js";

const $ = (selector) => document.querySelector(selector);
const fileInput = $("#zip-file");
const passwordForm = $("#password-form");
const passwordInput = $("#zip-password");
const dropzone = $("#dropzone");
const status = $("#status");
const workspace = $("#workspace");
const metricInput = $("#metric");
const trendInput = $("#show-trend");
const trendMode = $("#trend-mode");
const intervalInput = $("#trend-interval");
const linesInput = $("#show-lines");
const compareStats = $("#compare-stats");
const download = $("#download");
const imageButton = $("#export-image");
const gadgetbridgeFile = $("#gadgetbridge-file");
const gadgetbridgeDropzone = $("#gadgetbridge-dropzone");
const gadgetbridgeUploadStatus = $("#gadgetbridge-upload-status");
const removeGadgetbridge = $("#remove-gadgetbridge");
const gadgetbridgeExport = $("#gadgetbridge-export");
const gadgetbridgeStatus = $("#gadgetbridge-status");
const chart = new ChartView({
  canvas: $("#chart"), empty: $("#empty-chart"), tooltip: $("#chart-tooltip"),
  selection: $("#chart-selection"), feedback: $("#chart-feedback"), reset: $("#reset-zoom"),
});
const COLORS = ["#128c7c", "#e36c50", "#5668bb", "#b28a28", "#b05a9c", "#3384a8", "#638e39", "#ac6252"];
let worker;
let bounds;
let request = 0;
let nextId = 1;
let periods = [];
let results = new Map();
let rangePending = false;
let downloadBusy = false;
let updateTimer;
let descriptions = null;
let descriptionError = "";
let pendingFile = null;
let gadgetbridgeBusy = false;
let backupFile = null;
let backupLoaded = false;
let healthFiles = 0;

for (const [index, metric] of METRICS.entries()) metricInput.add(new Option(metric.label, index));

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function referencePeriod() {
  return periods.reduce((first, period) => !first || period.id < first.id ? period : first, null);
}

function updateDownloadState() {
  const reference = referencePeriod();
  download.disabled = downloadBusy || rangePending || !reference || !(results.get(reference.id)?.count);
}

function updateGadgetbridgeState() {
  gadgetbridgeFile.disabled = gadgetbridgeBusy;
  removeGadgetbridge.disabled = gadgetbridgeBusy;
  removeGadgetbridge.hidden = !backupFile;
  gadgetbridgeExport.disabled = gadgetbridgeBusy || !bounds || !backupLoaded;
}

function setGadgetbridgeUploadStatus(message, error = false) {
  gadgetbridgeUploadStatus.textContent = message;
  gadgetbridgeUploadStatus.classList.toggle("error", error);
}

function showTimeline(data, combined) {
  bounds = data.bounds;
  $("#data-summary").textContent = `${data.count.toLocaleString()} time-series rows · ${healthFiles} Huawei health data files${combined ? " · Gadgetbridge backup" : ""} · ${bounds[0]} to ${bounds[1]} UTC`;
  periods = [];
  results = new Map();
  nextId = 1;
  workspace.hidden = false;
  addPeriod(bounds[0], bounds[1]);
}

function loadGadgetbridge() {
  if (!backupFile || !bounds) return;
  gadgetbridgeBusy = true;
  backupLoaded = false;
  workspace.hidden = true;
  updateGadgetbridgeState();
  setGadgetbridgeUploadStatus(`Reading ${backupFile.name} locally…`);
  worker.postMessage({ type: "load-gadgetbridge", file: backupFile });
}

function chooseGadgetbridge(file) {
  if (!file || gadgetbridgeBusy) return;
  backupFile = file;
  backupLoaded = false;
  gadgetbridgeStatus.textContent = "";
  updateGadgetbridgeState();
  if (bounds) loadGadgetbridge();
  else setGadgetbridgeUploadStatus(`Selected ${file.name}. Load a Huawei Health ZIP to combine the data.`);
}

function options() {
  return { lines: linesInput.checked, trend: trendInput.checked, mode: trendMode.value, interval: Number(intervalInput.value) };
}

function layers() {
  return periods.map((period) => ({ ...period, ...results.get(period.id) }));
}

function renderChart(resetZoom = true) {
  const data = layers();
  chart.setData(data, METRICS[Number(metricInput.value)], options(), resetZoom);
  const readings = chart.layers.reduce((sum, layer) => sum + layer.stats.count, 0);
  const count = chart.layers.length;
  $("#chart-summary").textContent = `${readings.toLocaleString()} raw readings · ${count} visible ${count === 1 ? "period" : "periods"}`;
  imageButton.disabled = !chart.geometry;
}

function loadFile(file) {
  if (!file) return;
  clearTimeout(updateTimer);
  worker?.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => handleMessage(data);
  worker.onerror = (event) => {
    setStatus(`Processing failed: ${event.message || "worker error"}`, true);
    workspace.hidden = true;
    passwordForm.hidden = true;
    passwordInput.value = "";
    pendingFile = null;
    bounds = null;
    gadgetbridgeBusy = false;
    backupLoaded = false;
    updateGadgetbridgeState();
    gadgetbridgeStatus.textContent = `Processing failed: ${event.message || "worker error"}`;
    worker.terminate();
  };
  pendingFile = file;
  passwordForm.hidden = true;
  passwordInput.value = "";
  bounds = null;
  gadgetbridgeBusy = false;
  backupLoaded = false;
  if (backupFile) setGadgetbridgeUploadStatus(`Selected ${backupFile.name}. Waiting for Huawei Health data.`);
  gadgetbridgeStatus.textContent = "";
  updateGadgetbridgeState();
  workspace.hidden = true;
  periods = [];
  results = new Map();
  descriptions = null;
  descriptionError = "";
  nextId = 1;
  downloadBusy = false;
  rangePending = false;
  chart.clearInteraction();
  setStatus(`Reading ${file.name} locally…`);
  worker.postMessage({ type: "load", file });
}

function handleMessage(data) {
  if (data.type === "progress") {
    setStatus(data.message);
  } else if (data.type === "password-required") {
    passwordForm.hidden = false;
    setStatus(data.message, true);
    passwordInput.focus();
  } else if (data.type === "loaded") {
    pendingFile = null;
    passwordForm.hidden = true;
    passwordInput.value = "";
    healthFiles = data.files;
    metricInput.value = "0";
    if (data.descriptionWorkbook) {
      try {
        descriptions = readDescriptions(data.descriptionWorkbook);
      } catch (error) {
        descriptionError = `Could not read the export's measurement descriptions: ${error.message}`;
      }
    }
    renderDescription();
    setStatus("Export ready. All processing is local.");
    showTimeline(data, false);
    updateGadgetbridgeState();
    if (backupFile) loadGadgetbridge();
  } else if (data.type === "gadgetbridge-loaded") {
    gadgetbridgeBusy = false;
    backupLoaded = true;
    setGadgetbridgeUploadStatus(`${backupFile.name} loaded. Charts combine both sources.`);
    showTimeline(data, true);
    updateGadgetbridgeState();
  } else if (data.type === "gadgetbridge-cleared") {
    gadgetbridgeBusy = false;
    setGadgetbridgeUploadStatus("");
    showTimeline(data, false);
    updateGadgetbridgeState();
  } else if (data.type === "gadgetbridge-error") {
    gadgetbridgeBusy = false;
    backupLoaded = false;
    backupFile = null;
    setGadgetbridgeUploadStatus(`Could not read Gadgetbridge backup: ${data.message}`, true);
    showTimeline(data, false);
    updateGadgetbridgeState();
  } else if (data.type === "compare") {
    if (data.request !== request) return;
    results = new Map(data.periods.map((period) => [period.id, period]));
    rangePending = false;
    const readings = data.periods.reduce((sum, period) => sum + period.stats.count, 0);
    $("#chart-title").textContent = METRICS[Number(metricInput.value)].label;
    $("#chart-unit").textContent = METRICS[Number(metricInput.value)].unit || "value";
    $("#range-message").textContent = readings ? "" : "No readings for this measurement in the selected periods.";
    renderChart();
    renderStatistics();
    updateDownloadState();
  } else if (data.type === "download") {
    saveBlob(data.blob, `health_timeseries_${data.start}_${data.end}.xlsx`);
    downloadBusy = false;
    updateDownloadState();
    download.firstChild.textContent = "Download Excel ";
    setStatus(`Downloaded ${data.count.toLocaleString()} time-series rows.`);
  } else if (data.type === "gadgetbridge-export") {
    const now = new Date();
    const two = (value) => String(value).padStart(2, "0");
    const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    saveBlob(data.blob, `gadgetbridge_${stamp}.zip`);
    gadgetbridgeBusy = false;
    updateGadgetbridgeState();
    const [heart, resting, oxygen, stress] = data.counts.map((count) => count.toLocaleString());
    gadgetbridgeStatus.textContent = `Partial backup download started: ${heart} heart rate, ${resting} resting heart rate, ${stress} stress and ${oxygen} oxygen measurements, plus sleep stages. Other Huawei data was not imported.`;
  } else if (data.type === "error") {
    if (data.operation === "compare" && data.request !== request) return;
    if (data.operation === "download") downloadBusy = false;
    if (data.operation === "gadgetbridge-export") {
      gadgetbridgeBusy = false;
      updateGadgetbridgeState();
      gadgetbridgeStatus.textContent = `Export failed: ${data.message}`;
      return;
    }
    if (data.operation === "compare") {
      rangePending = false;
      results.clear();
      $("#range-message").textContent = data.message;
    }
    updateDownloadState();
    download.firstChild.textContent = "Download Excel ";
    if (data.operation === "load") {
      workspace.hidden = true;
      pendingFile = null;
      passwordForm.hidden = true;
      passwordInput.value = "";
    }
    setStatus(data.message, true);
  }
}

function renderDescription() {
  const container = $("#measurement-description");
  container.replaceChildren();
  if (descriptionError) {
    container.textContent = descriptionError;
    return;
  }
  const entries = descriptions?.[Number(metricInput.value)] ?? [];
  if (!entries.length) {
    container.textContent = "No description for this measurement was found in the export.";
    return;
  }
  const title = document.createElement("strong");
  title.textContent = "Descriptions from the export";
  const list = document.createElement("ul");
  for (const entry of entries) {
    const item = document.createElement("li");
    item.textContent = `${entry.key}: ${entry.text}`;
    list.append(item);
  }
  container.append(title, list);
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < bounds[0] || value > bounds[1]) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function makeLabel(text, input) {
  const label = document.createElement("label");
  label.append(text, input);
  return label;
}

function makeButton(text, title, action, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary-button";
  button.textContent = text;
  button.setAttribute("aria-label", title);
  button.title = title;
  button.disabled = disabled;
  button.addEventListener("click", action);
  return button;
}

function renderPeriods() {
  const list = $("#period-list");
  list.replaceChildren();
  const reference = referencePeriod();
  periods.forEach((period, index) => {
    const row = document.createElement("div");
    row.className = "period-row";
    row.dataset.periodId = period.id;
    const name = document.createElement("div");
    name.className = "period-name";
    name.textContent = period.name;
    if (period.id === reference.id) {
      const badge = document.createElement("small");
      badge.textContent = "Reference / Excel";
      name.append(badge);
    }
    const start = document.createElement("input");
    const end = document.createElement("input");
    for (const [input, property] of [[start, "start"], [end, "end"]]) {
      input.type = "date";
      input.required = true;
      input.min = bounds[0];
      input.max = bounds[1];
      input.value = period[property];
      input.setAttribute("aria-label", `${period.name} ${property} date`);
      input.addEventListener("change", () => {
        period[property] = input.value;
        if (validDate(period.start) && validDate(period.end)) {
          period.end = correctedEnd(period.start, period.end, bounds[1]);
          end.value = period.end;
        }
        updatePeriods();
      });
    }
    const timeInputs = [];
    for (const [property, label] of [["startClock", "start"], ["endClock", "end"]]) {
      const input = document.createElement("input");
      input.type = "time";
      input.step = "1";
      input.value = period[property];
      input.setAttribute("aria-label", `${period.name} ${label} time UTC`);
      input.addEventListener("change", () => {
        period[property] = input.value;
        updatePeriods();
      });
      timeInputs.push(input);
    }
    const color = document.createElement("input");
    color.type = "color";
    color.value = period.color;
    color.setAttribute("aria-label", `${period.name} color`);
    color.addEventListener("input", () => {
      period.color = color.value;
      if (!rangePending && results.size) {
        chart.tooltip.hidden = true;
        renderChart(false);
        renderStatistics();
      }
    });
    const buttons = document.createElement("div");
    buttons.className = "period-buttons";
    const visibility = makeButton("", `Show ${period.name} on chart`, () => {
      period.visible = !period.visible;
      visibility.setAttribute("aria-pressed", String(period.visible));
      visibility.title = `${period.visible ? "Hide" : "Show"} ${period.name} on chart`;
      if (!rangePending && results.size) renderChart();
    });
    visibility.classList.add("period-visibility");
    visibility.setAttribute("aria-pressed", String(period.visible));
    visibility.title = `${period.visible ? "Hide" : "Show"} ${period.name} on chart`;
    visibility.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M3 3l18 18"/></svg>';
    buttons.append(
      visibility,
      makeButton("↓", `Move ${period.name} toward the back`, () => movePeriod(index, -1), index === 0),
      makeButton("↑", `Move ${period.name} toward the front`, () => movePeriod(index, 1), index === periods.length - 1),
      makeButton("Remove", `Remove ${period.name}`, () => removePeriod(period.id)),
    );
    const from = document.createElement("div");
    from.className = "period-datetime";
    from.append(makeLabel("From", start), makeLabel("Time (UTC)", timeInputs[0]));
    const to = document.createElement("div");
    to.className = "period-datetime";
    to.append(makeLabel("To", end), makeLabel("Time (UTC)", timeInputs[1]));
    row.append(name, from, to, makeLabel("Color", color), buttons);
    list.append(row);
  });
}

function addPeriod(start, end) {
  const reference = referencePeriod();
  const id = nextId++;
  periods.push({
    id, name: `Period ${id}`, start: start ?? reference?.start ?? bounds[0],
    end: end ?? reference?.start ?? bounds[1], startClock: "", endClock: "", visible: true,
    color: COLORS[(id - 1) % COLORS.length],
  });
  renderPeriods();
  updatePeriods();
}

function removePeriod(id) {
  periods = periods.filter((period) => period.id !== id);
  renderPeriods();
  updatePeriods();
}

function movePeriod(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= periods.length) return;
  [periods[index], periods[target]] = [periods[target], periods[index]];
  renderPeriods();
  if (!rangePending && results.size) {
    chart.clearInteraction();
    renderChart(false);
    renderStatistics();
  }
}

function updatePeriods() {
  if (!worker || !bounds) return;
  clearTimeout(updateTimer);
  request++;
  rangePending = true;
  results = new Map();
  updateDownloadState();
  chart.setData([], METRICS[Number(metricInput.value)], options());
  imageButton.disabled = true;
  $("#statistics").replaceChildren();
  $("#chart-summary").textContent = "";
  if (!periods.length) {
    rangePending = false;
    $("#range-message").textContent = "Add a period to view measurements.";
    updateDownloadState();
    return;
  }
  try {
    for (const period of periods) rangeTimestamps(period.start, period.end, bounds, period.startClock, period.endClock);
    const interval = Number(intervalInput.value);
    if (trendInput.checked && trendMode.value === "minutes" && (!Number.isInteger(interval) || interval < 1 || interval > 525600)) {
      throw new Error("Trend interval must be between 1 and 525,600 minutes");
    }
    if (trendInput.checked && trendMode.value === "readings" && (!Number.isInteger(interval) || interval < 1 || interval > 101 || interval % 2 !== 1)) {
      throw new Error("Reading window must be an odd number from 1 to 101");
    }
    $("#range-message").textContent = "Updating chart and statistics…";
    const message = {
      type: "compare", periods: periods.map(({ id, start, end, startClock, endClock }) => ({ id, start, end, startClock, endClock })),
      metric: Number(metricInput.value), trend: trendInput.checked, mode: trendMode.value, interval, request,
    };
    updateTimer = setTimeout(() => worker.postMessage(message), 120);
  } catch (error) {
    rangePending = false;
    $("#range-message").textContent = error.message;
    updateDownloadState();
  }
}

const STAT_FIELDS = [
  ["count", "Readings"], ["mean", "Mean"], ["median", "Median"], ["min", "Min"], ["max", "Max"],
];
const formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function numberText(value, difference = false) {
  if (value === null || value === undefined) return "—";
  return `${difference && value > 0 ? "+" : ""}${formatter.format(value)}`;
}

function statisticsTable(differences) {
  const table = document.createElement("table");
  const caption = document.createElement("caption");
  caption.className = "visually-hidden";
  caption.textContent = differences ? "Raw statistics differences versus reference" : "Raw statistics by period";
  table.append(caption);
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const title of ["Period", "Start (UTC)", "End (UTC)", ...STAT_FIELDS.map(([, title]) => title)]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = title;
    headRow.append(cell);
  }
  head.append(headRow);
  table.append(head);
  const body = document.createElement("tbody");
  const baseline = results.get(referencePeriod()?.id)?.stats;
  for (const period of periods) {
    const stats = results.get(period.id)?.stats;
    if (!stats) continue;
    const row = document.createElement("tr");
    const label = document.createElement("td");
    const wrapper = document.createElement("span");
    wrapper.className = "table-period";
    const swatch = document.createElement("span");
    swatch.className = "table-swatch";
    swatch.style.backgroundColor = period.color;
    wrapper.append(swatch, document.createTextNode(period.name + (period.id === referencePeriod().id ? " (reference)" : "")));
    label.append(wrapper);
    row.append(label);
    for (const date of [`${period.start} ${period.startClock || "00:00:00"}`, `${period.end} ${period.endClock || "23:59:59.999"}`]) {
      const cell = document.createElement("td");
      cell.textContent = date;
      row.append(cell);
    }
    for (const [key] of STAT_FIELDS) {
      const cell = document.createElement("td");
      let value = stats[key];
      if (differences) value = value === null || baseline?.[key] == null ? null : value - baseline[key];
      cell.textContent = numberText(value, differences);
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body);
  const container = document.createElement("div");
  container.className = "table-wrap";
  container.append(table);
  return container;
}

function renderStatistics() {
  const container = $("#statistics");
  container.replaceChildren();
  if (!results.size || !periods.length) return;
  container.append(statisticsTable(false));
  if (compareStats.checked) {
    const title = document.createElement("h4");
    title.className = "comparison-heading";
    title.textContent = `Difference versus ${referencePeriod().name} (raw values)`;
    container.append(title, statisticsTable(true));
  }
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

fileInput.addEventListener("change", () => { loadFile(fileInput.files[0]); fileInput.value = ""; });
gadgetbridgeFile.addEventListener("change", () => {
  chooseGadgetbridge(gadgetbridgeFile.files[0]);
  gadgetbridgeFile.value = "";
});
removeGadgetbridge.addEventListener("click", () => {
  const wasLoaded = backupLoaded;
  backupFile = null;
  backupLoaded = false;
  gadgetbridgeStatus.textContent = "";
  setGadgetbridgeUploadStatus("");
  if (bounds && wasLoaded) {
    gadgetbridgeBusy = true;
    workspace.hidden = true;
    worker.postMessage({ type: "clear-gadgetbridge" });
  }
  updateGadgetbridgeState();
});
gadgetbridgeExport.addEventListener("click", () => {
  if (!worker || !bounds || !backupFile || !backupLoaded || gadgetbridgeBusy) return;
  gadgetbridgeBusy = true;
  updateGadgetbridgeState();
  gadgetbridgeStatus.textContent = "Preparing the partial backup locally. Large exports may take a few minutes…";
  worker.postMessage({ type: "gadgetbridge-export", file: backupFile });
});
passwordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!pendingFile || !passwordInput.value) return;
  worker.postMessage({ type: "load", file: pendingFile, password: passwordInput.value });
  passwordInput.value = "";
  passwordForm.hidden = true;
  setStatus("Unlocking ZIP locally…");
});
$("#cancel-password").addEventListener("click", () => {
  worker?.terminate();
  pendingFile = null;
  passwordInput.value = "";
  passwordForm.hidden = true;
  setStatus("ZIP import cancelled.");
});
for (const [zone, handler] of [[dropzone, loadFile], [gadgetbridgeDropzone, chooseGadgetbridge]]) {
  for (const event of ["dragenter", "dragover"]) zone.addEventListener(event, (e) => { e.preventDefault(); zone.classList.add("dragging"); });
  for (const event of ["dragleave", "drop"]) zone.addEventListener(event, (e) => { e.preventDefault(); zone.classList.remove("dragging"); });
  zone.addEventListener("drop", (event) => handler(event.dataTransfer.files[0]));
}
$("#add-period").addEventListener("click", () => addPeriod());
metricInput.addEventListener("change", () => { renderDescription(); updatePeriods(); });
trendInput.addEventListener("change", () => { intervalInput.disabled = trendMode.disabled = !trendInput.checked; updatePeriods(); });
trendMode.addEventListener("change", () => {
  const readings = trendMode.value === "readings";
  $("#trend-value-label").textContent = readings ? "Median window (readings)" : "Median interval (minutes)";
  intervalInput.max = readings ? "101" : "525600";
  intervalInput.step = readings ? "2" : "1";
  intervalInput.value = readings ? "5" : "1";
  updatePeriods();
});
intervalInput.addEventListener("change", updatePeriods);
linesInput.addEventListener("change", () => { if (!rangePending && results.size) renderChart(false); });
compareStats.addEventListener("change", renderStatistics);
window.addEventListener("resize", () => {
  if (!workspace.hidden && !rangePending && results.size) {
    chart.clearInteraction();
    renderChart(false);
  }
});
download.addEventListener("click", () => {
  const reference = referencePeriod();
  try {
    if (!reference) throw new Error("Add a period first");
    rangeTimestamps(reference.start, reference.end, bounds, reference.startClock, reference.endClock);
    downloadBusy = true;
    updateDownloadState();
    download.firstChild.textContent = "Preparing Excel… ";
    setStatus("Preparing Excel locally. Large ranges may take a moment…");
    worker.postMessage({ type: "download", start: reference.start, end: reference.end, startClock: reference.startClock, endClock: reference.endClock });
  } catch (error) {
    setStatus(error.message, true);
  }
});
imageButton.addEventListener("click", async () => {
  try {
    imageButton.disabled = true;
    saveBlob(await chart.exportImage(), "health_comparison.png");
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    imageButton.disabled = !chart.geometry;
  }
});
