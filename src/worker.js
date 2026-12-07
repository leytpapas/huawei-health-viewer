import { dateBounds, readHealthZip, rangeTimestamps, selectRows, ZipPasswordError } from "./health.js";
import { createExcel } from "./excel.js";
import { medianTrend, readingMedianTrend, summarize } from "./comparison.js";
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { combineTimelineRows, mergeGadgetbridge, readGadgetbridgeRows } from "./gadgetbridge.js";

let rows = null;
let huaweiRows = null;
let huaweiSleepStages = null;
let huaweiSleepError = "";
let bounds = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      rows = null;
      huaweiRows = null;
      huaweiSleepStages = null;
      huaweiSleepError = "";
      bounds = null;
      const result = await readHealthZip(data.file, ({ files }) => {
        self.postMessage({ type: "progress", message: `Reading health data… ${files} files processed` });
      }, data.password);
      rows = result.rows;
      huaweiRows = result.rows;
      huaweiSleepStages = result.sleepStages;
      huaweiSleepError = result.sleepError;
      bounds = dateBounds(rows);
      self.postMessage({ type: "loaded", bounds, count: rows.length, files: result.files, seen: result.seen, descriptionWorkbook: result.descriptionWorkbook });
    } else if (data.type === "load-gadgetbridge") {
      if (!huaweiRows) throw new Error("Choose a Huawei ZIP first");
      const SQL = await initSqlJs({ locateFile: () => wasmUrl });
      const backupRows = await readGadgetbridgeRows(SQL, data.file);
      rows = combineTimelineRows(huaweiRows, backupRows);
      bounds = dateBounds(rows);
      self.postMessage({ type: "gadgetbridge-loaded", bounds, count: rows.length });
    } else if (data.type === "clear-gadgetbridge") {
      if (!huaweiRows) throw new Error("Choose a Huawei ZIP first");
      rows = huaweiRows;
      bounds = dateBounds(rows);
      self.postMessage({ type: "gadgetbridge-cleared", bounds, count: rows.length });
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
    } else if (data.type === "gadgetbridge-export") {
      if (!rows) throw new Error("Choose a Huawei ZIP first");
      if (huaweiSleepError) throw new Error(huaweiSleepError);
      const SQL = await initSqlJs({ locateFile: () => wasmUrl });
      const result = await mergeGadgetbridge(SQL, data.file, huaweiRows, huaweiSleepStages);
      self.postMessage({ type: "gadgetbridge-export", ...result });
    } else {
      throw new Error("Unknown request");
    }
  } catch (error) {
    if (data.type === "load" && error instanceof ZipPasswordError) {
      self.postMessage({ type: "password-required", message: error.message });
    } else if (data.type === "load-gadgetbridge") {
      rows = huaweiRows;
      bounds = dateBounds(rows);
      self.postMessage({ type: "gadgetbridge-error", message: error.message, bounds, count: rows.length });
    } else {
      self.postMessage({ type: "error", message: error.message, request: data.request, operation: data.type });
    }
  }
};
