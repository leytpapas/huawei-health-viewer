import { BlobReader, BlobWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { mergeSleep } from "./gadgetbridge-sleep.js";

const ACTIVITY_COLUMNS = ["HEART_RATE", "RESTING_HEART_RATE", "SPO"];

function validateDatabase(db) {
  if (db.exec("PRAGMA integrity_check")[0]?.values[0]?.[0] !== "ok") throw new Error("Gadgetbridge database integrity check failed");
  if (db.exec("PRAGMA user_version")[0]?.values[0]?.[0] !== 160) throw new Error("Unsupported Gadgetbridge database version; only version 160 has been tested");
  const devices = db.exec("SELECT _id, TYPE_NAME FROM DEVICE WHERE lower(MANUFACTURER) = 'huawei'");
  const users = db.exec('SELECT _id FROM "USER"');
  if (devices[0]?.values.length !== 1 || users[0]?.values.length !== 1) {
    throw new Error("The backup must contain exactly one Huawei device and one user");
  }
  if (devices[0].values[0][1] !== "HUAWEIWATCHGT2") throw new Error("Only Huawei Watch GT 2 backups have been tested");
  return [devices[0].values[0][0], users[0].values[0][0]];
}

async function backupEntries(reader) {
  const entries = await reader.getEntries();
  const names = new Set();
  for (const entry of entries) {
    if (names.has(entry.filename)) throw new Error("Gadgetbridge backup contains duplicate ZIP entries");
    if (entry.encrypted) throw new Error("Encrypted Gadgetbridge backups are not supported");
    names.add(entry.filename);
  }
  if (!names.has("database/Gadgetbridge") || !names.has("gadgetbridge.json")) throw new Error("Not a Gadgetbridge backup ZIP");
  if (names.has("database/Gadgetbridge-wal") || names.has("database/Gadgetbridge-shm")) throw new Error("Backups with SQLite journal files are not supported");
  const database = entries.find((entry) => entry.filename === "database/Gadgetbridge");
  if (!database.getData) throw new Error("Gadgetbridge database entry is invalid");
  const original = await database.getData(new BlobWriter(), { checkCrc32: true, useWebWorkers: false });
  return { entries, database, bytes: new Uint8Array(await original.arrayBuffer()) };
}

export async function readGadgetbridgeRows(SQL, backup) {
  const reader = new ZipReader(new BlobReader(backup), { useWebWorkers: false });
  try {
    const { bytes } = await backupEntries(reader);
    const db = new SQL.Database(bytes);
    try {
      const [device] = validateDatabase(db);
      const rows = [];
      const activity = db.prepare(`SELECT TIMESTAMP, OTHER_TIMESTAMP, HEART_RATE, RESTING_HEART_RATE, SPO
        FROM HUAWEI_ACTIVITY_SAMPLE WHERE DEVICE_ID = ? AND TIMESTAMP <= OTHER_TIMESTAMP`);
      const stress = db.prepare("SELECT START_TIME, TIMESTAMP, STRESS FROM HUAWEI_STRESS_SAMPLE WHERE DEVICE_ID = ?");
      const workout = db.prepare(`SELECT d.TIMESTAMP, d.HEART_RATE FROM HUAWEI_WORKOUT_DATA_SAMPLE d
        JOIN HUAWEI_WORKOUT_SUMMARY_SAMPLE s ON s.WORKOUT_ID = d.WORKOUT_ID WHERE s.DEVICE_ID = ?`);
      try {
        activity.bind([device]);
        while (activity.step()) {
          const [start, end, rawHeart, resting, oxygen] = activity.get();
          const heart = rawHeart === -1 ? 0 : rawHeart & 255;
          if (heart > 0 || resting > 0 || oxygen > 0) rows.push([start * 1000, end * 1000, heart || null, resting > 0 ? resting : null, null, oxygen > 0 ? oxygen : null, null]);
        }
        stress.bind([device]);
        while (stress.step()) {
          const [start, end, value] = stress.get();
          if (value >= 0) rows.push([start, end, null, null, value, null, null]);
        }
        workout.bind([device]);
        while (workout.step()) {
          const [timestamp, rawHeart] = workout.get();
          const heart = rawHeart === -1 ? 0 : rawHeart & 255;
          if (heart > 0) rows.push([timestamp * 1000, timestamp * 1000, heart, null, null, null, null]);
        }
      } finally {
        activity.free();
        stress.free();
        workout.free();
      }
      return rows;
    } finally {
      db.close();
    }
  } finally {
    await reader.close();
  }
}

export function combineTimelineRows(huawei, gadgetbridge) {
  const times = Array.from({ length: 4 }, () => new Set());
  const indices = [2, 3, 4, 5];
  for (const row of huawei) {
    for (const [metric, index] of indices.entries()) {
      if (row[index] != null) times[metric].add(row[metric === 2 ? 1 : 0]);
    }
  }
  const seen = new Set();
  const merged = huawei.slice();
  for (const row of gadgetbridge) {
    const result = [row[0], row[1], null, null, null, null, null];
    let hasValue = false;
    for (const [metric, index] of indices.entries()) {
      const value = row[index];
      if (value == null) continue;
      const timestamp = row[metric === 2 ? 1 : 0];
      const key = `${metric}:${timestamp}:${value}`;
      if (times[metric].has(timestamp) || seen.has(key)) continue;
      seen.add(key);
      result[index] = value;
      hasValue = true;
    }
    if (hasValue) merged.push(result);
  }
  return merged.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function measurements(rows) {
  const intervals = new Map();
  const byTime = [new Map(), new Map(), new Map(), new Map()];
  for (const row of rows) {
    const [start, end] = row;
    for (const [metric, index] of [2, 3, 5, 4].entries()) {
      const value = row[index];
      if (value == null) continue;
      const max = metric === 3 || metric === 2 ? 100 : 255;
      if (!Number.isInteger(value) || value < (metric === 3 ? 0 : 1) || value > max) {
        throw new Error("A supported measurement has an invalid value");
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
        throw new Error("A supported measurement has an invalid interval");
      }
      if (metric !== 3 && (start % 1000 || end % 1000 || start < 0 || end / 1000 > 2147483647)) {
        throw new Error("An activity measurement has an unsupported timestamp");
      }
      const time = metric === 3 ? end : start;
      const previous = byTime[metric].get(time);
      if (previous && (previous.start !== start || previous.end !== end || previous.value !== value)) {
        throw new Error("Conflicting Huawei measurements share a timestamp; resolve them before exporting");
      }
      byTime[metric].set(time, { start, end, value });
      if (metric !== 3) {
        const key = `${start}:${end}`;
        const interval = intervals.get(key) ?? { start, end, values: [null, null, null] };
        interval.values[metric] = value;
        intervals.set(key, interval);
      }
    }
  }
  return { intervals: [...intervals.values()], stress: [...byTime[3].values()], counts: byTime.map((values) => values.size) };
}

function mergeDatabase(SQL, bytes, rows, sleepStages) {
  const data = measurements(rows);
  if (!data.counts.some(Boolean) && !sleepStages.length) throw new Error("No supported measurements to export");
  const db = new SQL.Database(bytes);
  try {
    const [device, user] = validateDatabase(db);
    db.run("BEGIN");
    const start = db.prepare(`INSERT INTO HUAWEI_ACTIVITY_SAMPLE
      (TIMESTAMP, DEVICE_ID, USER_ID, OTHER_TIMESTAMP, SOURCE, RAW_KIND, RAW_INTENSITY, STEPS, CALORIES, DISTANCE, SPO, HEART_RATE, RESTING_HEART_RATE)
      VALUES (?, ?, ?, ?, 11, -1, -1, -1, -1, -1, -1, -1, -1)
      ON CONFLICT(TIMESTAMP, DEVICE_ID, OTHER_TIMESTAMP, SOURCE) DO NOTHING`);
    const clear = ACTIVITY_COLUMNS.map((column) => db.prepare(`UPDATE HUAWEI_ACTIVITY_SAMPLE SET ${column} = -1
      WHERE TIMESTAMP = ? AND DEVICE_ID = ? AND SOURCE = 11 AND OTHER_TIMESTAMP > TIMESTAMP AND ${column} != -1`));
    const set = ACTIVITY_COLUMNS.map((column) => db.prepare(`UPDATE HUAWEI_ACTIVITY_SAMPLE SET ${column} = ?
      WHERE TIMESTAMP = ? AND DEVICE_ID = ? AND OTHER_TIMESTAMP = ? AND SOURCE = 11`));
    const stress = db.prepare(`INSERT INTO HUAWEI_STRESS_SAMPLE (TIMESTAMP, DEVICE_ID, USER_ID, STRESS, LEVEL, START_TIME)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(TIMESTAMP, DEVICE_ID)
      DO UPDATE SET USER_ID=excluded.USER_ID, STRESS=excluded.STRESS, LEVEL=excluded.LEVEL, START_TIME=excluded.START_TIME`);
    try {
      for (const interval of data.intervals) {
        const from = interval.start / 1000;
        const to = interval.end / 1000;
        for (let i = 0; i < ACTIVITY_COLUMNS.length; i++) {
          if (interval.values[i] !== null) clear[i].run([from, device]);
        }
        start.run([from, device, user, to]);
        start.run([to, device, user, from]);
        for (let i = 0; i < ACTIVITY_COLUMNS.length; i++) {
          if (interval.values[i] !== null) set[i].run([interval.values[i], from, device, to]);
        }
      }
      for (const sample of data.stress) {
        const level = sample.value < 30 ? 1 : sample.value < 60 ? 2 : sample.value < 80 ? 3 : 4;
        stress.run([sample.end, device, user, sample.value, level, sample.start]);
      }
    } finally {
      start.free();
      clear.forEach((statement) => statement.free());
      set.forEach((statement) => statement.free());
      stress.free();
    }
    mergeSleep(db, device, user, sleepStages);
    db.run("COMMIT");
    if (db.exec("PRAGMA integrity_check")[0]?.values[0]?.[0] !== "ok") throw new Error("Merged database integrity check failed");
    return { bytes: db.export(), counts: data.counts };
  } finally {
    db.close();
  }
}

export async function mergeGadgetbridge(SQL, backup, rows, sleepStages = []) {
  const reader = new ZipReader(new BlobReader(backup), { useWebWorkers: false });
  try {
    const { entries, database, bytes } = await backupEntries(reader);
    const merged = mergeDatabase(SQL, bytes, rows, sleepStages);
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    for (const entry of entries) {
      if (entry.directory) {
        await writer.add(entry.filename, undefined, { sourceEntry: entry });
      } else {
        if (!entry.getData) throw new Error(`Invalid backup entry: ${entry.filename}`);
        const contents = entry === database
          ? new Blob([merged.bytes])
          : await entry.getData(new BlobWriter(), { checkCrc32: true, useWebWorkers: false });
        await writer.add(entry.filename, new BlobReader(contents), { sourceEntry: entry });
      }
    }
    return { blob: await writer.close(), counts: merged.counts };
  } finally {
    await reader.close();
  }
}
