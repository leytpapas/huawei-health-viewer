import { Unzip, UnzipInflate } from "fflate";
import {
  BlobReader, ERR_INVALID_AUTHENTICATION_CODE, ERR_INVALID_COMPRESSED_DATA,
  ERR_INVALID_CRC32, ERR_INVALID_PASSWORD, ERR_INVALID_UNCOMPRESSED_SIZE, ZipReader,
} from "@zip.js/zip.js";

export const METRICS = [
  { key: "heart_rate_bpm", label: "Heart rate", unit: "bpm" },
  { key: "resting_heart_rate_bpm", label: "Resting heart rate", unit: "bpm" },
  { key: "stress_score", label: "Stress", unit: "score" },
  { key: "blood_oxygen_percent", label: "Blood oxygen", unit: "%" },
  { key: "vo2_max", label: "VO₂ max", unit: "" },
];

const SPECS = {
  DYNAMIC_HEART_RATE: [0, ["bpm"]],
  DATA_POINT_DYNAMIC_HEARTRATE: [0, []],
  RESTING_HEART_RATE: [1, ["restBpm", "oldRestBpm"]],
  DATA_POINT_NEW_REST_HEARTRATE: [1, []],
  DATA_POINT_REST_HEARTRATE: [1, []],
  STRESS: [2, ["stressScore"]],
  STRESS_DATA: [2, ["score"]],
  BLOOD_OXYGEN_SATURATION: [3, ["spo2", "avgSaturation"]],
  VO2MAX: [4, ["vo2Max"]],
};

const SLEEP_STAGES = {
  PROFESSIONAL_SLEEP_SHALLOW: 1,
  PROFESSIONAL_SLEEP_DREAM: 2,
  PROFESSIONAL_SLEEP_DEEP: 3,
  PROFESSIONAL_SLEEP_WAKE: 4,
  PROFESSIONAL_SLEEP_NOON: 5,
};

const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_DESCRIPTION_BYTES = 8 * 1024 * 1024;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MIN_EXCEL_TIME = Date.UTC(1900, 0, 1);
const MAX_EXCEL_TIME = Date.UTC(10000, 0, 1);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isHealthFile(name) {
  return /^health detail data.*\.json$/i.test(name.split("/").pop());
}

function isDescriptionFile(name) {
  return /^health detail data\s*-\s*data field description\.xlsx$/i.test(name.split("/").pop());
}

export class ZipPasswordError extends Error {
  constructor(message = "This ZIP requires a password.") {
    super(message);
    this.name = "ZipPasswordError";
  }
}

export function metricIndexForKey(key) {
  return SPECS[key]?.[0];
}

export function parsePoint(point) {
  const spec = SPECS[point?.key];
  if (!spec) return null;
  const [metric, fields] = spec;
  let value;
  try {
    value = typeof point.value === "string" ? JSON.parse(point.value) : point.value;
  } catch {
    throw new Error(`${point.key}: invalid JSON value`);
  }
  if (fields.length) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${point.key}: expected an object value`);
    }
    const field = fields.find((name) => Object.hasOwn(value, name));
    if (!field) throw new Error(`${point.key}: missing expected measurement field`);
    value = value[field];
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${point.key}: expected a finite numeric value`);
  }
  const { startTime: start, endTime: end } = point;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start ||
      start < MIN_EXCEL_TIME || end >= MAX_EXCEL_TIME) {
    throw new Error(`${point.key}: invalid or unsupported measurement interval`);
  }
  return { start, end, metric, value };
}

export function addRecords(map, records) {
  if (!Array.isArray(records)) throw new Error("Expected an array of health records");
  let count = 0;
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("Invalid health record");
    }
    const points = record.samplePoints ?? [];
    if (!Array.isArray(points)) throw new Error("Invalid samplePoints");
    for (const point of points) {
      const measurement = parsePoint(point);
      if (!measurement) continue;
      count++;
      const { start, end, metric, value } = measurement;
      const key = `${start}:${end}`;
      let interval = map.get(key);
      if (!interval) {
        interval = { start, end, values: [] };
        map.set(key, interval);
      }
      const values = interval.values[metric] ??= [];
      if (!values.includes(value)) values.push(value);
    }
  }
  return count;
}

export function finishRows(map) {
  const intervals = Array.from(map.values()).sort((a, b) => a.start - b.start || a.end - b.end);
  const rows = [];
  for (const interval of intervals) {
    for (const values of interval.values) values?.sort((a, b) => a - b);
    const count = Math.max(...METRICS.map((_, metric) => interval.values[metric]?.length ?? 0));
    for (let i = 0; i < count; i++) {
      rows.push([interval.start, interval.end, ...METRICS.map((_, metric) => interval.values[metric]?.[i] ?? null)]);
    }
  }
  return rows;
}

async function validateZip(file) {
  if (file.size < 22) throw new Error("Not a valid ZIP file");
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) !== 0x06054b50 || i + 22 + view.getUint16(i + 20, true) !== tail.length) continue;
    const disk = view.getUint16(i + 4, true);
    const directoryDisk = view.getUint16(i + 6, true);
    const entries = view.getUint16(i + 10, true);
    const size = view.getUint32(i + 12, true);
    const offset = view.getUint32(i + 16, true);
    if (disk || directoryDisk || entries === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new Error("Multi-part and ZIP64 archives are not supported");
    }
    if (view.getUint16(i + 8, true) !== entries || offset + size > file.size - 22) {
      throw new Error("Invalid ZIP directory");
    }
    if (size > MAX_DIRECTORY_BYTES) throw new Error("ZIP directory exceeds the 64 MiB limit");
    const directory = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
    const files = new Map();
    let position = 0;
    for (let entry = 0; entry < entries; entry++) {
      if (position + 46 > directory.length || dir.getUint32(position, true) !== 0x02014b50) {
        throw new Error("Invalid ZIP directory entry");
      }
      const flags = dir.getUint16(position + 8, true);
      const compression = dir.getUint16(position + 10, true);
      const checksum = dir.getUint32(position + 16, true);
      const compressedSize = dir.getUint32(position + 20, true);
      const originalSize = dir.getUint32(position + 24, true);
      const nameLength = dir.getUint16(position + 28, true);
      const extraLength = dir.getUint16(position + 30, true);
      const commentLength = dir.getUint16(position + 32, true);
      const end = position + 46 + nameLength + extraLength + commentLength;
      if (end > directory.length) throw new Error("Invalid ZIP directory entry length");
      const nameBytes = directory.subarray(position + 46, position + 46 + nameLength);
      const name = flags & 0x800
        ? new TextDecoder("utf-8", { fatal: true }).decode(nameBytes)
        : Array.from(nameBytes, (byte) => String.fromCharCode(byte)).join("");
      if (isHealthFile(name) || isDescriptionFile(name)) {
        const encrypted = Boolean(flags & 1);
        if (compression !== 0 && compression !== 8 && !(encrypted && compression === 99)) throw new Error(`${name}: unsupported compression method`);
        if (compressedSize === 0xffffffff || originalSize === 0xffffffff) throw new Error(`${name}: ZIP64 entries are not supported`);
        const limit = isDescriptionFile(name) ? MAX_DESCRIPTION_BYTES : MAX_FILE_BYTES;
        if (originalSize > limit) throw new Error(`${name}: exceeds the ${limit / 1024 / 1024} MiB per-file limit`);
        if (files.has(name)) throw new Error(`${name}: duplicate ZIP entry`);
        files.set(name, { checksum, originalSize, encrypted });
      }
      position = end;
    }
    if (position !== directory.length) throw new Error("Invalid ZIP directory size");
    return files;
  }
  throw new Error("Invalid or incomplete ZIP file");
}

export async function readHealthZip(file, progress = () => {}, password) {
  const expectedFiles = await validateZip(file);
  if ([...expectedFiles.values()].some((entry) => entry.encrypted) && !password) throw new ZipPasswordError();
  const intervals = new Map();
  const sleep = new Map();
  let files = 0;
  let completed = 0;
  let seen = 0;
  let descriptionWorkbook = null;
  let descriptionFiles = 0;
  let processed = 0;
  const processData = (name, data, expected, description, checkCrc) => {
    if (data.length !== expected.originalSize || (checkCrc && crc32(data) !== expected.checksum)) {
      throw new Error(`${name}: ZIP integrity check failed`);
    }
    if (description) {
      descriptionWorkbook = data;
    } else {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^\uFEFF/, "");
        const records = JSON.parse(text);
        seen += addRecords(intervals, records);
        for (const record of records) {
          for (const point of record.samplePoints ?? []) {
            if (!Object.hasOwn(SLEEP_STAGES, point?.key)) continue;
            const stage = SLEEP_STAGES[point.key];
            const priority = record.mergedFlag === 1 ? 1 : 0;
            const previous = sleep.get(point.startTime);
            if (!previous || priority > previous.priority) {
              sleep.set(point.startTime, { end: point.endTime, priority, stage, conflict: false });
            } else if (priority === previous.priority) {
              if (point.endTime !== previous.end || previous.stage !== stage) previous.conflict = true;
            }
          }
        }
      } catch (error) {
        throw new Error(`${name}: ${error.message}`);
      }
      completed++;
      progress({ files: completed, bytes: file.size });
    }
    processed++;
  };
  const unzip = new Unzip((entry) => {
    const description = isDescriptionFile(entry.name);
    if (!description && !isHealthFile(entry.name)) return;
    const expected = expectedFiles.get(entry.name);
    if (!expected) throw new Error(`${entry.name}: missing or duplicate ZIP directory entry`);
    if (expected.encrypted) return;
    expectedFiles.delete(entry.name);
    if (description) {
      if (++descriptionFiles > 1) throw new Error("Multiple health detail description workbooks found in the ZIP");
    } else {
      files++;
    }
    let length = 0;
    const parts = [];
    entry.ondata = (error, chunk, final) => {
      if (error) throw new Error(`${entry.name}: ${error.message}`);
      length += chunk.length;
      const limit = description ? MAX_DESCRIPTION_BYTES : MAX_FILE_BYTES;
      if (length > limit) throw new Error(`${entry.name}: exceeds the ${limit / 1024 / 1024} MiB per-file limit`);
      parts.push(chunk);
      if (!final) return;
      const data = new Uint8Array(length);
      let offset = 0;
      for (const part of parts) {
        data.set(part, offset);
        offset += part.length;
      }
      processData(entry.name, data, expected, description, true);
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const reader = file.stream().getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      unzip.push(value, false);
    }
    unzip.push(new Uint8Array(), true);
  } finally {
    reader.releaseLock();
  }
  if ([...expectedFiles.values()].some((entry) => entry.encrypted)) {
    const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
    try {
      for (const entry of await zip.getEntries()) {
        const name = entry.filenameUTF8
          ? new TextDecoder("utf-8", { fatal: true }).decode(entry.rawFilename)
          : Array.from(entry.rawFilename, (byte) => String.fromCharCode(byte)).join("");
        const expected = expectedFiles.get(name);
        if (!expected?.encrypted) continue;
        if (!entry.encrypted || !entry.getData) throw new Error(`${name}: invalid encrypted ZIP entry`);
        if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) throw new Error(`${name}: unsupported compression method`);
        expectedFiles.delete(name);
        const description = isDescriptionFile(name);
        if (description) {
          if (++descriptionFiles > 1) throw new Error("Multiple health detail description workbooks found in the ZIP");
        } else {
          files++;
        }
        let length = 0;
        const parts = [];
        const output = new WritableStream({
          write(chunk) {
            length += chunk.length;
            if (length > expected.originalSize) throw new Error(`${name}: ZIP integrity check failed`);
            parts.push(chunk);
          },
        });
        try {
          await entry.getData(output, { password, checkCrc32: true, checkAuthenticationCode: true, useWebWorkers: false });
        } catch (error) {
          if (error.message === ERR_INVALID_PASSWORD) throw new ZipPasswordError("Incorrect ZIP password. Please try again.");
          if (error.message === ERR_INVALID_AUTHENTICATION_CODE || (entry.zipCrypto &&
              [ERR_INVALID_CRC32, ERR_INVALID_COMPRESSED_DATA, ERR_INVALID_UNCOMPRESSED_SIZE].includes(error.message))) {
            throw new ZipPasswordError("Incorrect password or damaged encrypted ZIP data. Please check the password and try again.");
          }
          throw new Error(`${name}: ${error.message}`);
        }
        const data = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
          data.set(part, offset);
          offset += part.length;
        }
        processData(name, data, expected, description, false);
      }
    } finally {
      await zip.close();
    }
  }
  if (!files) throw new Error("No health detail data JSON files found in the ZIP");
  if (processed !== files + descriptionFiles || expectedFiles.size) throw new Error("The ZIP contains incomplete health data files");
  if (!seen) throw new Error("No supported measurements found in the health detail data");
  const rows = finishRows(intervals);
  let sleepError = "";
  const sleepStages = [...sleep.entries()].map(([start, sample]) => {
    if (!Number.isSafeInteger(start) || start < 0 || start % 60000 ||
        sample.end !== start + 60000 || sample.end / 1000 > 2147483647) {
      sleepError ||= "Huawei sleep stage has an unsupported interval";
    }
    if (sample.conflict) sleepError ||= "Conflicting Huawei sleep stages have the same priority";
    return [start, sample.stage];
  }).sort((a, b) => a[0] - b[0]);
  return { rows, sleepStages, sleepError, files, seen, descriptionWorkbook };
}

export function dateBounds(rows) {
  if (!rows.length) throw new Error("No measurements found");
  return [utcDate(rows[0][0]), utcDate(rows[rows.length - 1][0])];
}

export function utcDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function clockMilliseconds(value) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] || 0) > 59) {
    throw new Error("Enter valid UTC times");
  }
  return Number(match[1]) * 3600000 + Number(match[2]) * 60000 +
    Number(match[3] || 0) * 1000 + Number((match[4] || "").padEnd(3, "0"));
}

export function rangeTimestamps(start, end, bounds, startClock = "", endClock = "") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    throw new Error("Enter both dates in the available range");
  }
  const first = Date.parse(`${start}T00:00:00Z`);
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(first) || !Number.isFinite(last) || utcDate(first) !== start || utcDate(last) !== end) {
    throw new Error("Enter valid dates");
  }
  if (start < bounds[0] || end > bounds[1] || start > end) {
    throw new Error("Choose a start and end within the available range, with start no later than end");
  }
  const from = first + (startClock ? clockMilliseconds(startClock) : 0);
  const through = last + (endClock ? clockMilliseconds(endClock) : 86399999);
  if (from > through) {
    throw new Error("Choose a start no later than the end");
  }
  return [from, through + 1];
}

export function selectRows(rows, start, end) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][0] < start) lo = mid + 1;
    else hi = mid;
  }
  const from = lo;
  hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][0] < end) lo = mid + 1;
    else hi = mid;
  }
  return rows.slice(from, lo);
}
