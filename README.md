# Health Timeline for Huawei Health

A static, browser-only viewer for Huawei Health export ZIPs. It plots supported
measurements and downloads an Excel time series for an inclusive UTC date
range. The browser reads the ZIP locally; no health data is uploaded or saved
to a server. Closing or refreshing the page clears the in-memory data. The
downloaded workbook is saved by your browser.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
```

Open the displayed local URL, select the Huawei export `.zip`, then choose
dates between the earliest and latest supported measurements. You can plot a
metric and download all supported metrics for the selected range. Dates use
the measurement **start** time in UTC; both dates include the entire day.
Ranges with no observations are allowed but cannot be downloaded.
Drag horizontally across the chart to zoom into a time interval. Hover over a
point (or tap it on a touchscreen) to see its original value and UTC timestamp;
use **Reset zoom** to return to the selected date range. Changing the date range
or measurement also resets the zoom. Zooming changes only the chart: Excel
downloads still include all measurements in the selected dates.
For keyboard navigation, focus the chart and use the left and right arrow keys
to inspect readings. Press `+` or `-` to zoom around the selected reading.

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

Only files named `health detail data*.json` inside the ZIP are read. Supported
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
a modern desktop browser is recommended. Password-protected and unsupported
archives will produce an error.

## Checks

```sh
npm test
npm run build
```
