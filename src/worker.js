import { dateBounds, readHealthZip, rangeTimestamps, selectRows } from "./health.js";
import { createExcel } from "./excel.js";

let rows = null;
let bounds = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      rows = null;
      bounds = null;
      const result = await readHealthZip(data.file, ({ files }) => {
        self.postMessage({ type: "progress", message: `Reading health data… ${files} files processed` });
      });
      rows = result.rows;
      bounds = dateBounds(rows);
      self.postMessage({ type: "loaded", bounds, count: rows.length, files: result.files, seen: result.seen });
    } else if (data.type === "range") {
      if (!rows) throw new Error("Choose a ZIP first");
      const [start, end] = rangeTimestamps(data.start, data.end, bounds);
      const selected = selectRows(rows, start, end);
      const metricIndex = data.metric + 2;
      const points = [];
      for (const row of selected) if (row[metricIndex] !== null) points.push([row[0], row[metricIndex]]);
      self.postMessage({ type: "range", request: data.request, points, count: selected.length });
    } else if (data.type === "download") {
      if (!rows) throw new Error("Choose a ZIP first");
      const [start, end] = rangeTimestamps(data.start, data.end, bounds);
      const selected = selectRows(rows, start, end);
      self.postMessage({ type: "download", blob: createExcel(selected), count: selected.length, start: data.start, end: data.end });
    } else {
      throw new Error("Unknown request");
    }
  } catch (error) {
    self.postMessage({ type: "error", message: error.message, request: data.request, operation: data.type });
  }
};
