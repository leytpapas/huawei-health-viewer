import { dateBounds, readHealthZip, rangeTimestamps, selectRows, ZipPasswordError } from "./health.js";
import { createExcel } from "./excel.js";
import { medianTrend, readingMedianTrend, summarize } from "./comparison.js";

let rows = null;
let bounds = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      rows = null;
      bounds = null;
      const result = await readHealthZip(data.file, ({ files }) => {
        self.postMessage({ type: "progress", message: `Reading health data… ${files} files processed` });
      }, data.password);
      rows = result.rows;
      bounds = dateBounds(rows);
      self.postMessage({ type: "loaded", bounds, count: rows.length, files: result.files, seen: result.seen, descriptionWorkbook: result.descriptionWorkbook });
    } else if (data.type === "compare") {
      if (!rows) throw new Error("Choose a ZIP first");
      if (!Number.isInteger(data.metric) || data.metric < 0 || data.metric > 4) throw new Error("Invalid measurement");
      if (data.trend && data.mode === "minutes" && (!Number.isInteger(data.interval) || data.interval < 1 || data.interval > 525600)) {
        throw new Error("Trend interval must be between 1 and 525,600 minutes");
      }
      if (data.trend && data.mode !== "minutes" && data.mode !== "readings") {
        throw new Error("Invalid trend mode");
      }
      const metricIndex = data.metric + 2;
      const periods = data.periods.map((period) => {
        const [start, end] = rangeTimestamps(period.start, period.end, bounds, period.startClock, period.endClock);
        const selected = selectRows(rows, start, end);
        const points = [];
        for (const row of selected) if (row[metricIndex] !== null) points.push([row[0] - start, row[metricIndex]]);
        return {
          id: period.id, startTime: start, duration: end - start, points,
          count: selected.length, stats: summarize(points),
          trend: !data.trend ? [] : data.mode === "readings"
            ? readingMedianTrend(points, data.interval)
            : medianTrend(points, data.interval * 60000, end - start),
        };
      });
      self.postMessage({ type: "compare", request: data.request, periods });
    } else if (data.type === "download") {
      if (!rows) throw new Error("Choose a ZIP first");
      const [start, end] = rangeTimestamps(data.start, data.end, bounds, data.startClock, data.endClock);
      const selected = selectRows(rows, start, end);
      self.postMessage({ type: "download", blob: createExcel(selected), count: selected.length, start: data.start, end: data.end });
    } else {
      throw new Error("Unknown request");
    }
  } catch (error) {
    if (data.type === "load" && error instanceof ZipPasswordError) {
      self.postMessage({ type: "password-required", message: error.message });
    } else {
      self.postMessage({ type: "error", message: error.message, request: data.request, operation: data.type });
    }
  }
};
