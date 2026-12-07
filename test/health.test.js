import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { addRecords, dateBounds, finishRows, parsePoint, rangeTimestamps, readHealthZip, selectRows, ZipPasswordError } from "../src/health.js";
import { createExcel } from "../src/excel.js";

const point = (key, value, startTime, endTime = startTime + 60000) => ({ key, value, startTime, endTime });
const one = Date.UTC(2024, 0, 1, 23, 59);
const two = Date.UTC(2024, 0, 2);

test("maps Huawei formats, deduplicates equal values, and retains conflicts", () => {
  const map = new Map();
  const records = [{ samplePoints: [
    point("DYNAMIC_HEART_RATE", '{"bpm":72}', one),
    point("DATA_POINT_DYNAMIC_HEARTRATE", "72.0", one),
    point("DYNAMIC_HEART_RATE", '{"bpm":75}', one),
    point("STRESS_DATA", '{"score":20}', one),
    point("RESTING_HEART_RATE", '{"restBpm":55}', two),
    point("BLOOD_OXYGEN_SATURATION", '{"avgSaturation":97}', two),
    point("VO2MAX", '{"vo2Max":40}', two),
    point("PROFESSIONAL_SLEEP_DEEP", "", two),
  ] }];
  assert.equal(addRecords(map, records), 7);
  assert.deepEqual(finishRows(map), [
    [one, one + 60000, 72, null, 20, null, null],
    [one, one + 60000, 75, null, null, null, null],
    [two, two + 60000, null, 55, null, 97, 40],
  ]);
  assert.throws(() => parsePoint(point("DYNAMIC_HEART_RATE", "{}", one)), /missing expected/);
  assert.throws(() => parsePoint(point("DYNAMIC_HEART_RATE", '{"bpm":false}', one)), /finite/);
  assert.throws(() => parsePoint(point("DYNAMIC_HEART_RATE", '{"bpm":1}', one, one - 1)), /interval/);
});

test("reads supported files in ZIP and rejects invalid or incomplete archives", async () => {
  const json = JSON.stringify([{ samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one)] }]);
  const zip = zipSync({
    "export/Health detail data & description/health detail data1.json": strToU8(json),
    "other.json": strToU8("not JSON"),
  });
  const result = await readHealthZip(new Blob([zip]));
  assert.equal(result.files, 1);
  assert.equal(result.rows.length, 1);
  await assert.rejects(readHealthZip(new Blob([zip.slice(0, -5)])), /ZIP/);
  await assert.rejects(readHealthZip(new Blob([zipSync({ "other.json": strToU8("[]") })])), /No health detail/);
  await assert.rejects(readHealthZip(new Blob([zipSync({ "health detail data.json": strToU8("{") })])), /health detail data.json/);
  const corrupt = zipSync({ "health detail data.json": strToU8(json) }, { level: 0 });
  const marker = strToU8('bpm');
  const index = corrupt.findIndex((value, i) => value === marker[0] && corrupt[i + 1] === marker[1] && corrupt[i + 2] === marker[2]);
  assert.ok(index > 0);
  corrupt[index] = "c".charCodeAt(0);
  await assert.rejects(readHealthZip(new Blob([corrupt])), /integrity check failed/);
});

test("collects sleep stages and prefers merged Huawei records regardless of file order", async () => {
  const records = [
    { mergedFlag: 1, samplePoints: [point("PROFESSIONAL_SLEEP_DEEP", "", one)] },
    { mergedFlag: 0, samplePoints: [point("PROFESSIONAL_SLEEP_SHALLOW", "", one)] },
    { mergedFlag: 0, samplePoints: [point("PROFESSIONAL_SLEEP_DREAM", "", one + 60000)] },
    { samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one)] },
  ];
  const zip = new Blob([zipSync({ "health detail data.json": strToU8(JSON.stringify(records)) })]);
  const result = await readHealthZip(zip);
  assert.deepEqual(result.sleepStages, [[one, 3], [one + 60000, 2]]);
});

test("keeps the timeline available when sleep records cannot be exported", async () => {
  const records = [
    { mergedFlag: 1, samplePoints: [point("PROFESSIONAL_SLEEP_DEEP", "", one)] },
    { mergedFlag: 1, samplePoints: [point("PROFESSIONAL_SLEEP_SHALLOW", "", one)] },
    { samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one)] },
  ];
  const result = await readHealthZip(new Blob([zipSync({ "health detail data.json": strToU8(JSON.stringify(records)) })]));
  assert.equal(result.rows.length, 1);
  assert.match(result.sleepError, /conflicting/i);
});

test("reads the optional description workbook without counting it as health data", async () => {
  const json = JSON.stringify([{ samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one)] }]);
  const name = "Health detail data & description/Health detail data-Data Field Description.xlsx";
  const workbook = strToU8("workbook bytes");
  const zip = zipSync({ "health detail data.json": strToU8(json), [name]: workbook });
  const result = await readHealthZip(new Blob([zip]));
  assert.equal(result.files, 1);
  assert.deepEqual(result.descriptionWorkbook, workbook);
  const withoutWorkbook = await readHealthZip(new Blob([zipSync({ "health detail data.json": strToU8(json) })]));
  assert.equal(withoutWorkbook.descriptionWorkbook, null);
  const duplicates = zipSync({
    "health detail data.json": strToU8(json), [name]: workbook,
    "other/Health detail data-Data Field Description.xlsx": workbook,
  });
  await assert.rejects(readHealthZip(new Blob([duplicates])), /Multiple health detail description/);
});

test("unlocks AES and ZipCrypto entries, including mixed archives and descriptions", async () => {
  const json = JSON.stringify([{ samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one), point("PROFESSIONAL_SLEEP_DEEP", "", one)] }]);
  for (const zipCrypto of [false, true]) {
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add("health detail data.json", new TextReader(json), { password: "test-password", zipCrypto });
    await writer.add("health detail data2.json", new TextReader(json));
    await writer.add("Health detail data-Data Field Description.xlsx", new TextReader("example"), { password: "test-password", zipCrypto });
    const archive = await writer.close();
    await assert.rejects(readHealthZip(archive), ZipPasswordError);
    await assert.rejects(readHealthZip(archive, () => {}, "wrong-password"), ZipPasswordError);
    const result = await readHealthZip(archive, () => {}, "test-password");
    assert.equal(result.files, 2);
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.sleepStages, [[one, 3]]);
    assert.equal(strFromU8(result.descriptionWorkbook), "example");
  }
});

test("ignores unrelated encrypted entries and rejects damaged AES data", async () => {
  const json = JSON.stringify([{ samplePoints: [point("DYNAMIC_HEART_RATE", '{"bpm":72}', one)] }]);
  const mixed = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await mixed.add("health detail data.json", new TextReader(json));
  await mixed.add("other.json", new TextReader("unrelated"), { password: "test-password" });
  assert.equal((await readHealthZip(await mixed.close())).rows.length, 1);

  const encrypted = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await encrypted.add("health detail data.json", new TextReader(json), { password: "test-password", level: 0 });
  const bytes = new Uint8Array(await (await encrypted.close()).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const directory = bytes.findIndex((value, index) => value === 0x50 && view.getUint32(index, true) === 0x02014b50);
  assert.ok(directory > 0);
  const compressedSize = view.getUint32(directory + 20, true);
  const dataOffset = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  bytes[dataOffset + compressedSize - 1] ^= 1;
  await assert.rejects(readHealthZip(new Blob([bytes]), () => {}, "test-password"), /Incorrect password or damaged/);
});

test("date range is inclusive in UTC and constrained to available dates", () => {
  const rows = [[one, one, 1], [two, two, 2], [two + 86399999, two, 3]];
  const bounds = dateBounds(rows);
  assert.deepEqual(bounds, ["2024-01-01", "2024-01-02"]);
  const [start, end] = rangeTimestamps("2024-01-02", "2024-01-02", bounds);
  assert.deepEqual(selectRows(rows, start, end), rows.slice(1));
  assert.throws(() => rangeTimestamps("2023-12-31", "2024-01-02", bounds), /available range/);
  assert.throws(() => rangeTimestamps("2024-01-02", "2024-01-01", bounds), /available range/);
  assert.throws(() => rangeTimestamps("2024-02-31", "2024-02-31", bounds), /valid dates/);
});

test("optional UTC times select inclusive endpoints, including a single instant", () => {
  const day = Date.UTC(2024, 0, 2);
  const bounds = ["2024-01-01", "2024-01-02"];
  const rows = [day + 3599999, day + 3600000, day + 7200000, day + 7200001]
    .map((time) => [time]);
  const range = rangeTimestamps("2024-01-02", "2024-01-02", bounds, "01:00", "02:00:00");
  assert.deepEqual(range, [day + 3600000, day + 7200001]);
  assert.deepEqual(selectRows(rows, ...range), rows.slice(1, 3));
  assert.deepEqual(rangeTimestamps("2024-01-02", "2024-01-02", bounds, "01:00", "01:00"), [day + 3600000, day + 3600001]);
  assert.deepEqual(rangeTimestamps("2024-01-02", "2024-01-02", bounds), [day, day + 86400000]);
  assert.deepEqual(rangeTimestamps("2024-01-01", "2024-01-02", bounds, "23:00", "01:00"), [day - 3600000, day + 3600001]);
  assert.throws(() => rangeTimestamps("2024-01-02", "2024-01-02", bounds, "02:00", "01:00"), /start no later/);
  assert.throws(() => rangeTimestamps("2024-01-02", "2024-01-02", bounds, "24:00", ""), /valid UTC times/);
});

test("Excel download includes dates, numbers and multiple sheets", async () => {
  const rows = [[one, one + 60000, 72, null, 20, null, null], [two, two, 80, 55, null, 97, 40]];
  const blob = createExcel(rows, 1);
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const workbook = strFromU8(files["xl/workbook.xml"]);
  assert.match(workbook, /Time series 1/);
  assert.match(workbook, /Time series 2/);
  const first = strFromU8(files["xl/worksheets/sheet1.xml"]);
  assert.match(first, /start_utc/);
  assert.match(first, /<c r="A2" s="1"><v>45292\.999305/);
  assert.match(first, /<c r="C2"><v>72<\/v><\/c>/);
  assert.doesNotMatch(first, /<c r="D2"/);
  const early = createExcel([[Date.UTC(1900, 0, 1), Date.UTC(1900, 2, 1), 60, null, null, null, null]]);
  const earlySheet = strFromU8(unzipSync(new Uint8Array(await early.arrayBuffer()))["xl/worksheets/sheet1.xml"]);
  assert.match(earlySheet, /<c r="A2" s="1"><v>1<\/v><\/c>/);
  assert.match(earlySheet, /<c r="B2" s="1"><v>61<\/v><\/c>/);
  assert.throws(() => createExcel([]), /No measurements/);
});
