import test from "node:test";
import assert from "node:assert/strict";
import initSqlJs from "sql.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { combineTimelineRows, mergeGadgetbridge, readGadgetbridgeRows } from "../src/gadgetbridge.js";

const SQL = await initSqlJs();
const start = 1704067200000;

function backup(version = 160, deviceType = "HUAWEIWATCHGT2", extraSql = "") {
  const db = new SQL.Database();
  db.run(`PRAGMA user_version=${version};
    CREATE TABLE DEVICE (_id INTEGER PRIMARY KEY, MANUFACTURER TEXT, TYPE_NAME TEXT);
    CREATE TABLE USER (_id INTEGER PRIMARY KEY);
    INSERT INTO DEVICE VALUES (1, 'Huawei', '${deviceType}');
    INSERT INTO USER VALUES (1);
    CREATE TABLE HUAWEI_ACTIVITY_SAMPLE (
      TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER NOT NULL, USER_ID INTEGER NOT NULL,
      OTHER_TIMESTAMP INTEGER NOT NULL, SOURCE INTEGER NOT NULL, RAW_KIND INTEGER NOT NULL,
      RAW_INTENSITY INTEGER NOT NULL, STEPS INTEGER NOT NULL, CALORIES INTEGER NOT NULL,
      DISTANCE INTEGER NOT NULL, SPO INTEGER NOT NULL, HEART_RATE INTEGER NOT NULL,
      RESTING_HEART_RATE INTEGER NOT NULL, PRIMARY KEY (TIMESTAMP, DEVICE_ID, OTHER_TIMESTAMP, SOURCE));
    CREATE TABLE HUAWEI_STRESS_SAMPLE (
      TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER NOT NULL, USER_ID INTEGER NOT NULL,
      STRESS INTEGER NOT NULL, LEVEL INTEGER NOT NULL, START_TIME INTEGER NOT NULL,
      PRIMARY KEY (TIMESTAMP, DEVICE_ID));
    CREATE TABLE HUAWEI_SLEEP_STAGE_SAMPLE (
      TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER NOT NULL, USER_ID INTEGER NOT NULL,
      STAGE INTEGER NOT NULL, PRIMARY KEY (TIMESTAMP, DEVICE_ID));
    CREATE TABLE HUAWEI_SLEEP_STATS_SAMPLE (
      TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER NOT NULL, USER_ID INTEGER NOT NULL,
      WAKEUP_TIME INTEGER NOT NULL, SLEEP_SCORE INTEGER NOT NULL,
      BED_TIME INTEGER NOT NULL, RISING_TIME INTEGER NOT NULL, PREPARE_SLEEP_TIME INTEGER NOT NULL,
      PRIMARY KEY (TIMESTAMP, DEVICE_ID));
    CREATE TABLE HUAWEI_WORKOUT_SUMMARY_SAMPLE (WORKOUT_ID INTEGER PRIMARY KEY, DEVICE_ID INTEGER);
    CREATE TABLE HUAWEI_WORKOUT_DATA_SAMPLE (WORKOUT_ID INTEGER, TIMESTAMP INTEGER, HEART_RATE INTEGER);
    INSERT INTO HUAWEI_WORKOUT_SUMMARY_SAMPLE VALUES (1, 1);
    INSERT INTO HUAWEI_WORKOUT_DATA_SAMPLE VALUES (1, 1704067320, -56);
    INSERT INTO HUAWEI_STRESS_SAMPLE VALUES (1704067260000,1,1,35,2,1704067200000);
    INSERT INTO HUAWEI_ACTIVITY_SAMPLE VALUES
      (1704067200,1,1,1704067260,11,-1,-1,50,12,30,-1,60,-1),
      (1704067260,1,1,1704067200,11,-1,-1,-1,-1,-1,-1,-1,-1);
    CREATE TABLE KEEP_ME (value TEXT);
    INSERT INTO KEEP_ME VALUES ('preserved');
    ${extraSql}`);
  const bytes = db.export();
  db.close();
  return new Blob([zipSync({
    "gadgetbridge.json": strToU8("{}"),
    "database/Gadgetbridge": bytes,
    "preferences.xml": strToU8("preserve preferences"),
    "files/note.txt": strToU8("preserve files"),
  })]);
}

function contents(blob) {
  return blob.arrayBuffer().then((bytes) => unzipSync(new Uint8Array(bytes)));
}

test("merges measurements while preserving unrelated database fields and backup entries", async () => {
  const result = await mergeGadgetbridge(SQL, backup(), [
    [start, start + 60000, 72, 55, 42, 97, 40],
  ]);
  const entries = await contents(result.blob);
  assert.equal(strFromU8(entries["preferences.xml"]), "preserve preferences");
  assert.equal(strFromU8(entries["files/note.txt"]), "preserve files");
  const db = new SQL.Database(entries["database/Gadgetbridge"]);
  assert.deepEqual(db.exec("SELECT STEPS,CALORIES,DISTANCE,HEART_RATE,RESTING_HEART_RATE,SPO FROM HUAWEI_ACTIVITY_SAMPLE WHERE TIMESTAMP=1704067200")[0].values, [[50, 12, 30, 72, 55, 97]]);
  assert.deepEqual(db.exec("SELECT STRESS,LEVEL,START_TIME,TIMESTAMP FROM HUAWEI_STRESS_SAMPLE")[0].values, [[42, 2, start, start + 60000]]);
  assert.deepEqual(db.exec("SELECT value FROM KEEP_ME")[0].values, [["preserved"]]);
  db.close();
  const again = await mergeGadgetbridge(SQL, result.blob, [[start, start + 60000, 72, 55, 42, 97, 40]]);
  const dbAgain = new SQL.Database((await contents(again.blob))["database/Gadgetbridge"]);
  assert.equal(dbAgain.exec("SELECT COUNT(*) FROM HUAWEI_ACTIVITY_SAMPLE")[0].values[0][0], 2);
  assert.equal(dbAgain.exec("SELECT COUNT(*) FROM HUAWEI_STRESS_SAMPLE")[0].values[0][0], 1);
  dbAgain.close();
});

test("rejects incompatible backups and ambiguous measurements", async () => {
  await assert.rejects(mergeGadgetbridge(SQL, backup(159), [[start, start + 60000, 70, null, null, null]]), /version/i);
  await assert.rejects(mergeGadgetbridge(SQL, backup(160, "OTHER"), [[start, start + 60000, 70, null, null, null]]), /Watch GT 2/i);
  await assert.rejects(mergeGadgetbridge(SQL, backup(), [
    [start, start + 60000, 70, null, null, null],
    [start, start + 60000, 71, null, null, null],
  ]), /conflict/i);
});

test("replaces a matching timestamp even when the previous interval differs", async () => {
  const result = await mergeGadgetbridge(SQL, backup(), [[start, start + 120000, 75, null, null, null]]);
  const db = new SQL.Database((await contents(result.blob))["database/Gadgetbridge"]);
  const rows = db.exec("SELECT OTHER_TIMESTAMP,STEPS,HEART_RATE FROM HUAWEI_ACTIVITY_SAMPLE WHERE TIMESTAMP=1704067200 ORDER BY OTHER_TIMESTAMP")[0].values;
  assert.deepEqual(rows, [[1704067260, 50, -1], [1704067320, -1, 75]]);
  db.close();
});

test("combines Huawei and Gadgetbridge timeline measurements without duplicating overlaps", async () => {
  const gadgetbridge = await readGadgetbridgeRows(SQL, backup());
  const huawei = [[start, start + 60000, 72, null, 42, null, 40]];
  const merged = combineTimelineRows(huawei, gadgetbridge);
  const values = (metric) => merged.filter((row) => row[metric] !== null).map((row) => [row[0], row[metric]]);
  assert.deepEqual(values(2), [[start, 72], [start + 120000, 200]]);
  assert.deepEqual(values(4), [[start, 42]]);
  assert.deepEqual(values(6), [[start, 40]]);
  assert.deepEqual(combineTimelineRows(huawei, []), huawei);
});

test("deduplicates Gadgetbridge readings and matches stress by end time", () => {
  const huawei = [[start, start + 60000, null, null, 42, null, null]];
  const gadgetbridge = [
    [start - 30000, start + 60000, 70, null, 35, null, null],
    [start - 30000, start + 60000, 70, null, 35, null, null],
    [start + 60000, start + 120000, null, null, 30, null, null],
  ];
  assert.deepEqual(combineTimelineRows(huawei, gadgetbridge), [
    [start - 30000, start + 60000, 70, null, null, null, null],
    huawei[0],
    gadgetbridge[2],
  ]);
});

test("merges sleep stages into overlapping sessions without losing other data", async () => {
  const original = backup(160, "HUAWEIWATCHGT2", `
    INSERT INTO HUAWEI_SLEEP_STATS_SAMPLE VALUES (${start - 60000},1,1,${start + 180000},83,-1,-1,-1);
    INSERT INTO HUAWEI_SLEEP_STAGE_SAMPLE VALUES (${start - 60000},1,1,1),(${start},1,1,1),(${start + 120000},1,1,2);
    INSERT INTO HUAWEI_ACTIVITY_SAMPLE VALUES
      (1704067140,1,1,1704067380,10,7,0,-1,-1,-1,-1,65,-1),
      (1704067380,1,1,1704067140,10,7,0,-1,-1,-1,-1,-1,-1);`);
  const stages = [[start, 3], [start + 60000, 2]];
  const result = await mergeGadgetbridge(SQL, original, [[start, start + 60000, 72, null, null, null]], stages);
  const db = new SQL.Database((await contents(result.blob))["database/Gadgetbridge"]);
  assert.deepEqual(db.exec("SELECT TIMESTAMP,STAGE FROM HUAWEI_SLEEP_STAGE_SAMPLE ORDER BY TIMESTAMP")[0].values,
    [[start - 60000, 1], [start, 3], [start + 60000, 2], [start + 120000, 2]]);
  assert.deepEqual(db.exec("SELECT TIMESTAMP,WAKEUP_TIME,SLEEP_SCORE FROM HUAWEI_SLEEP_STATS_SAMPLE")[0].values,
    [[start - 60000, start + 180000, 83]]);
  assert.deepEqual(db.exec("SELECT TIMESTAMP,OTHER_TIMESTAMP,RAW_KIND,HEART_RATE FROM HUAWEI_ACTIVITY_SAMPLE WHERE SOURCE=10 AND TIMESTAMP<OTHER_TIMESTAMP ORDER BY TIMESTAMP")[0].values,
    [[1704067140, 1704067200, 7, -1], [1704067140, 1704067380, -1, 65], [1704067320, 1704067380, 7, -1]]);
  db.close();
  const again = await mergeGadgetbridge(SQL, result.blob, [[start, start + 60000, 72, null, null, null]], stages);
  const repeated = new SQL.Database((await contents(again.blob))["database/Gadgetbridge"]);
  assert.equal(repeated.exec("SELECT COUNT(*) FROM HUAWEI_SLEEP_STAGE_SAMPLE")[0].values[0][0], 4);
  assert.equal(repeated.exec("SELECT COUNT(*) FROM HUAWEI_SLEEP_STATS_SAMPLE")[0].values[0][0], 1);
  repeated.close();
});

test("infers separate sessions for gaps and retains overlapping Gadgetbridge session details", async () => {
  const original = backup(160, "HUAWEIWATCHGT2", `
    INSERT INTO HUAWEI_SLEEP_STATS_SAMPLE VALUES (${start + 60000},1,1,${start + 180000},83,-1,-1,-1);
    INSERT INTO HUAWEI_SLEEP_STAGE_SAMPLE VALUES (${start + 120000},1,1,2);`);
  const result = await mergeGadgetbridge(SQL, original, [], [[start, 3], [start + 60000, 1], [start + 240000, 4]]);
  const db = new SQL.Database((await contents(result.blob))["database/Gadgetbridge"]);
  assert.deepEqual(db.exec("SELECT TIMESTAMP,WAKEUP_TIME,SLEEP_SCORE FROM HUAWEI_SLEEP_STATS_SAMPLE ORDER BY TIMESTAMP")[0].values,
    [[start, start + 180000, -1], [start + 60000, start + 180000, 83], [start + 240000, start + 300000, -1]]);
  assert.deepEqual(db.exec("SELECT TIMESTAMP,STAGE FROM HUAWEI_SLEEP_STAGE_SAMPLE ORDER BY TIMESTAMP")[0].values,
    [[start, 3], [start + 60000, 1], [start + 120000, 2], [start + 240000, 4]]);
  db.close();
});
