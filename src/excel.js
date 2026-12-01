import { Zip, ZipDeflate, strToU8 } from "fflate";
import { METRICS } from "./health.js";

const MAX_ROWS = 1_048_575;
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export function createExcel(rows, maxRows = MAX_ROWS) {
  if (!rows.length) throw new Error("No measurements in the selected date range");
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS) throw new Error("Invalid worksheet size");
  const sheetCount = Math.ceil(rows.length / maxRows);
  const chunks = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  const add = (name, text) => {
    const file = new ZipDeflate(name, { level: 6 });
    zip.add(file);
    file.push(strToU8(text), true);
  };
  add("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${Array.from({ length: sheetCount }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
</Types>`);
  add("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${Array.from({ length: sheetCount }, (_, i) => `<sheet name="Time series ${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
  add("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: sheetCount }, (_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheetCount + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  add("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  const headers = ["start_utc", "end_utc", ...METRICS.map((metric) => metric.key)];
  for (let sheet = 0; sheet < sheetCount; sheet++) {
    const file = new ZipDeflate(`xl/worksheets/sheet${sheet + 1}.xml`, { level: 6 });
    zip.add(file);
    let text = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="2" width="25" customWidth="1"/></cols><sheetData><row r="1">${headers.map((value, i) => `<c r="${String.fromCharCode(65 + i)}1" t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`;
    const first = sheet * maxRows;
    const last = Math.min(rows.length, first + maxRows);
    for (let i = first; i < last; i++) {
      const rowNumber = i - first + 2;
      const row = rows[i];
      text += `<row r="${rowNumber}">`;
      for (let column = 0; column < headers.length; column++) {
        if (row[column] == null) continue;
        let value = row[column];
        if (column < 2) {
          value = value / 86400000 + 25569;
          if (row[column] < Date.UTC(1900, 2, 1)) value--;
        }
        text += `<c r="${String.fromCharCode(65 + column)}${rowNumber}"${column < 2 ? ' s="1"' : ""}><v>${value}</v></c>`;
      }
      text += "</row>";
      if ((i - first) % 1000 === 999) {
        file.push(strToU8(text), false);
        text = "";
      }
    }
    file.push(strToU8(text + "</sheetData></worksheet>"), true);
  }
  zip.end();
  return new Blob(chunks, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
