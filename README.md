# Health Timeline for Huawei Health

A static, browser-only viewer for Huawei Health export ZIPs. It plots supported
measurements and downloads an Excel time series for an inclusive UTC date and
time range. The browser reads the ZIP locally; no health data is uploaded or saved
to a server. Closing or refreshing the page clears the in-memory data. The
downloaded workbook is saved by your browser.

## Gadgetbridge partial backup

1. In Gadgetbridge, open **Data management → Export ZIP** and keep that backup.
2. Load the Huawei Health ZIP and choose the Gadgetbridge backup alongside it.
   In **Take it with you**, export the partial Gadgetbridge ZIP.
3. In Gadgetbridge, open **Data management → Import ZIP**, select the generated
   ZIP and verify the resulting data.

**Import replaces Gadgetbridge's current database, devices and preferences.**
Use a fresh backup and keep both original ZIPs as recovery copies; anything
added to Gadgetbridge after the backup was taken will not be in the merged ZIP.
The export uses the entire Huawei archive, not the chart's date range. It
imports heart rate, resting heart rate, stress, blood oxygen and sleep stages,
replacing overlapping Gadgetbridge readings with Huawei values. Sleep sessions
are inferred from consecutive stage minutes; missing minutes can split sessions
and adjacent sessions can be joined. When Huawei sleep records disagree,
records marked as merged take precedence; unresolved same-priority conflicts
cause an export error. Steps, workouts, routes,
VO₂ max and other Huawei data are not imported. The Huawei ZIP is not added
as an attachment. Resting heart rate and oxygen display have not been verified on
the tested device. Backup contents are processed locally, but downloaded ZIPs
are unencrypted and should be stored securely.

Only unencrypted Gadgetbridge database version 160 backups containing exactly
one Huawei Watch GT 2 and one user are supported. Conflicting Huawei measurements
or unsupported timestamps cause an explicit error instead of an incomplete ZIP.
When both ZIPs are loaded, charts, statistics and Excel include supported
Gadgetbridge measurements, including workout heart-rate samples. Huawei values
take precedence at matching timestamps (for stress, matching end timestamps);
identical Gadgetbridge values at the same timestamp are shown once. VO₂ max
continues to come from Huawei only. Changing either source resets the chart
periods to the available range.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
```

Open the displayed local URL, select the Huawei export `.zip`, then choose
dates between the earliest and latest supported measurements. If relevant files
are encrypted, enter the ZIP password when prompted; it is used locally and
not saved. Encrypted relevant files must use the same password. Add as many
comparison periods as needed; each can be edited, colored, moved back or
forward, hidden from the graph with its eye button, or removed. Hiding a graph
does not change statistics, the reference period, or Excel data. Toggling
visibility resets chart zoom. Optional start and end times are in UTC, inclusive, and
can be specified to the second. Readings are selected by their start timestamp;
an end time includes that exact instant, but not later fractions of a second.
Leave a time blank to start at midnight or end at the last millisecond of that
day, respectively. Periods align at their
start times and use the same elapsed-time axis; shorter periods end earlier.
If a start date moves past its end date, the end date moves to the following
day, or to the same day if the start is the last available day. A start time
later than the end time on the same day must be corrected before continuing.

The earliest-added remaining period is the reference regardless of layer
order. Excel downloads all supported **raw** measurements for that period.
Ranges with no observations are allowed but cannot be downloaded.

Huawei raw readings are never filtered or replaced. The optional dashed median trend
is enabled by default and shows the median of readings in each elapsed-time
interval, one minute by default; change the interval or turn it off. A
one-minute interval can still summarize multiple readings in that minute.
Alternatively, choose a centered median over a configurable odd number of
readings (five by default in that mode). At the edges of a series or a gap
over five minutes, the window uses only available readings on the same side
of the gap; a one-reading window reproduces the raw values.
The trend is not an outlier detector and can hide short-lived changes; inspect
the raw points. Dense chart ranges show the raw minimum and maximum per pixel;
zoom in to inspect individual readings. The line checkbox connects raw
readings, but breaks at gaps greater than five minutes.

The statistics and comparison tables show each period's inclusive UTC start
and end dates and times. Statistics describe all raw readings for each complete
period, not just the zoomed view. The mean is reading-weighted rather than
time-weighted.
The comparison checkbox adds absolute differences from the reference period;
values are rounded for display. Empty periods show no value statistics. This
viewer is for exploration and cannot diagnose medical conditions or determine
whether a spike is an artifact.

Use **Export PNG** to save the current visible graph and legend, including only
shown periods; zoom affects the image but not Excel or statistics.
Drag horizontally across the chart to zoom into a time interval. Hover over a
point (or tap it on a touchscreen) to see its original value and UTC timestamp;
use **Reset zoom** to return to the selected range. Changing the date, time,
or measurement also resets the zoom. Zooming changes only the chart: Excel
downloads still include all measurements in the selected range.
For keyboard navigation, focus the chart and use the left and right arrow keys
to inspect readings across periods. Press `+` or `-` to zoom around the
selected reading.

## Publish on GitHub Pages

1. Review your Git author identity with `git config user.name` and
   `git config user.email`; commits to a public repository expose that identity.
2. Push this project to the `main` branch of your GitHub repository. If you
   have not configured a remote yet, first run:

   ```sh
   git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
   ```

   For any uncommitted changes, review and commit them first. Do not add your
   own health exports to the repository:

   ```sh
   git add .
   git status
   git commit -m "Initial health timeline"
   ```

   Then push:

   ```sh
   git push -u origin main
   ```
3. In the repository's **Settings → Pages**, set **Source** to **GitHub Actions**.
4. The included workflow tests, builds and deploys the static site on each push
   to `main`. The relative build paths support both user and project Pages URLs.

The build and deployment are separate jobs to reduce an intermittent GitHub
artifact-visibility race. If the deployment job still reports that the
`github-pages` artifact cannot be found, re-run **only the failed deployment
job** in GitHub Actions; do not re-run the successful build, which would upload
another artifact with the same name.

No backend, account, API key, or external runtime service is required. GitHub
serves the site files to visitors; it does not receive their selected ZIPs.
Review the deployed code and hosting provider's privacy policy before handling
sensitive data.

## Data and limitations

The viewer reads files named `health detail data*.json` and, when present,
`Health detail data-Data Field Description.xlsx` inside the ZIP. Descriptions
are the export's own field remarks and may be brief or unavailable. Supported
measurements are dynamic and resting heart rate, stress score, blood oxygen
saturation, and VO2 max. Other sections such as sleep, activities, routes and
alerts are not included. Huawei's duplicate representations are deduplicated
for equal interval, metric and value; conflicting values remain on separate
rows. A row is keyed by exact start and end times, with empty cells for metrics
not recorded in that interval.

Charts display individual readings when sparse and a per-pixel min/max
envelope when dense; exported Excel data is never downsampled or interpolated.
The XLSX contains real UTC date/time cells and numeric measurements. Files over
Excel's row limit are split into multiple sheets.

The ZIP must be a complete, single-part, non-ZIP64 archive using stored or
deflate compression. Each matching decompressed JSON file is limited to 256
MiB. Large exports can require substantial browser memory and processing time;
a modern desktop browser is recommended. Password-protected ZIPs using AES or
traditional ZipCrypto are supported; other encryption methods are not.
ZipCrypto is weak and should not be relied on to protect sensitive data.
The optional description workbook is limited to 8 MiB, and each required XML
file inside it is limited to 8 MiB.

## Checks

```sh
npm test
npm run build
```
