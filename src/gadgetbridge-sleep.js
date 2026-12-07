function sleepIntervals(stages) {
  const intervals = [];
  let previous = -1;
  for (const [timestamp, stage] of stages) {
    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp % 60000 ||
        (timestamp + 60000) / 1000 > 2147483647 ||
        !Number.isInteger(stage) || stage < 1 || stage > 5 || timestamp <= previous) {
      throw new Error("Huawei sleep stages have an invalid interval or conflicting timestamp");
    }
    const last = intervals.at(-1);
    if (last && last.end === timestamp) last.end += 60000;
    else intervals.push({ start: timestamp, end: timestamp + 60000 });
    previous = timestamp;
  }
  return intervals;
}

function subtractIntervals(start, end, intervals) {
  const remaining = [];
  let cursor = start;
  for (const interval of intervals) {
    if (interval.end <= cursor) continue;
    if (interval.start >= end) break;
    if (interval.start > cursor) remaining.push([cursor, Math.min(interval.start, end)]);
    cursor = Math.max(cursor, interval.end);
    if (cursor >= end) break;
  }
  if (cursor < end) remaining.push([cursor, end]);
  return remaining;
}

function splitWatchSleep(db, device, user, intervals) {
  const rows = [];
  const query = db.prepare(`SELECT TIMESTAMP,OTHER_TIMESTAMP,SOURCE,RAW_KIND,RAW_INTENSITY
    FROM HUAWEI_ACTIVITY_SAMPLE WHERE DEVICE_ID=? AND SOURCE IN (10,13)
    AND RAW_KIND IN (6,7,22102,22104,22105) AND TIMESTAMP<OTHER_TIMESTAMP`);
  try {
    query.bind([device]);
    while (query.step()) rows.push(query.get());
  } finally {
    query.free();
  }
  const clear = db.prepare(`UPDATE HUAWEI_ACTIVITY_SAMPLE SET RAW_KIND=-1
    WHERE DEVICE_ID=? AND SOURCE=? AND RAW_KIND=? AND
    ((TIMESTAMP=? AND OTHER_TIMESTAMP=?) OR (TIMESTAMP=? AND OTHER_TIMESTAMP=?))`);
  const insert = db.prepare(`INSERT INTO HUAWEI_ACTIVITY_SAMPLE
    (TIMESTAMP,DEVICE_ID,USER_ID,OTHER_TIMESTAMP,SOURCE,RAW_KIND,RAW_INTENSITY,STEPS,CALORIES,DISTANCE,SPO,HEART_RATE,RESTING_HEART_RATE)
    VALUES (?,?,?,?,?,?,?,-1,-1,-1,-1,-1,-1)
    ON CONFLICT(TIMESTAMP,DEVICE_ID,OTHER_TIMESTAMP,SOURCE) DO UPDATE SET RAW_KIND=excluded.RAW_KIND
    WHERE HUAWEI_ACTIVITY_SAMPLE.RAW_KIND IN (-1,excluded.RAW_KIND)`);
  try {
    for (const [start, end, source, kind, intensity] of rows) {
      const fragments = subtractIntervals(start * 1000, end * 1000, intervals);
      if (fragments.length === 1 && fragments[0][0] === start * 1000 && fragments[0][1] === end * 1000) continue;
      clear.run([device, source, kind, start, end, end, start]);
      for (const [from, to] of fragments) {
        if (from % 1000 || to % 1000) throw new Error("Cannot split a Gadgetbridge sleep interval at a sub-second boundary");
        for (const [a, b] of [[from / 1000, to / 1000], [to / 1000, from / 1000]]) {
          insert.run([a, device, user, b, source, kind, intensity]);
          if (db.getRowsModified() !== 1) throw new Error("Conflicting Gadgetbridge sleep intervals cannot be merged safely");
        }
      }
    }
  } finally {
    clear.free();
    insert.free();
  }
}

function mergeSessions(db, device, user, intervals) {
  const ranges = intervals.map(({ start, end }) => ({ start, end, huawei: true }));
  const query = db.prepare("SELECT TIMESTAMP,WAKEUP_TIME FROM HUAWEI_SLEEP_STATS_SAMPLE WHERE DEVICE_ID=?");
  try {
    query.bind([device]);
    while (query.step()) {
      const [start, end] = query.get();
      if (end > start) ranges.push({ start, end, huawei: false });
    }
  } finally {
    query.free();
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const combined = [];
  for (const range of ranges) {
    const last = combined.at(-1);
    if (last && range.start < last.end) {
      last.end = Math.max(last.end, range.end);
      last.huawei ||= range.huawei;
    } else {
      combined.push({ ...range });
    }
  }
  const columns = db.exec("PRAGMA table_info(HUAWEI_SLEEP_STATS_SAMPLE)")[0].values.map((row) => row[1]);
  const quote = (column) => `"${column.replaceAll('"', '""')}"`;
  const insert = db.prepare(`INSERT INTO HUAWEI_SLEEP_STATS_SAMPLE (${columns.map(quote).join(",")})
    VALUES (${columns.map(() => "?").join(",")})
    ON CONFLICT(TIMESTAMP,DEVICE_ID) DO UPDATE SET WAKEUP_TIME=MAX(WAKEUP_TIME,excluded.WAKEUP_TIME)`);
  try {
    for (const range of combined) {
      if (!range.huawei) continue;
      const values = {
        TIMESTAMP: range.start, DEVICE_ID: device, USER_ID: user, WAKEUP_TIME: range.end,
        BED_TIME: -1000, RISING_TIME: -1000, PREPARE_SLEEP_TIME: -1000,
      };
      insert.run(columns.map((column) => values[column] ?? -1));
    }
  } finally {
    insert.free();
  }
}

export function mergeSleep(db, device, user, stages) {
  if (!stages.length) return;
  const intervals = sleepIntervals(stages);
  splitWatchSleep(db, device, user, intervals);
  mergeSessions(db, device, user, intervals);
  const clear = db.prepare("DELETE FROM HUAWEI_SLEEP_STAGE_SAMPLE WHERE DEVICE_ID=? AND TIMESTAMP>=? AND TIMESTAMP<?");
  const insert = db.prepare("INSERT INTO HUAWEI_SLEEP_STAGE_SAMPLE (TIMESTAMP,DEVICE_ID,USER_ID,STAGE) VALUES (?,?,?,?)");
  try {
    for (const { start, end } of intervals) clear.run([device, start, end]);
    for (const [timestamp, stage] of stages) insert.run([timestamp, device, user, stage]);
  } finally {
    clear.free();
    insert.free();
  }
}
