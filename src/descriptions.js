import { unzipSync } from "fflate";
import { METRICS, metricIndexForKey } from "./health.js";

const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAX_XML_BYTES = 8 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

function extract(workbook, names) {
  return unzipSync(workbook, {
    filter: (entry) => {
      if (!names.includes(entry.name)) return false;
      if (entry.originalSize > MAX_XML_BYTES) throw new Error(`${entry.name}: description XML exceeds the 8 MiB limit`);
      return true;
    },
  });
}

function xml(files, name) {
  if (!files[name]) throw new Error(`Missing ${name}`);
  const document = new DOMParser().parseFromString(decoder.decode(files[name]), "application/xml");
  if (document.getElementsByTagName("parsererror").length) throw new Error(`Invalid XML in ${name}`);
  return document;
}

function cellText(cell, strings) {
  if (cell.getAttribute("t") === "inlineStr") {
    return Array.from(cell.getElementsByTagNameNS(SHEET_NS, "t"), (element) => element.textContent).join("");
  }
  const value = cell.getElementsByTagNameNS(SHEET_NS, "v")[0]?.textContent ?? "";
  if (cell.getAttribute("t") !== "s") return value;
  const index = Number(value);
  if (!/^\d+$/.test(value) || index >= strings.length) throw new Error("Invalid shared string index");
  return strings[index];
}

export function readDescriptions(workbook) {
  const workbookName = "xl/workbook.xml";
  const relationshipsName = "xl/_rels/workbook.xml.rels";
  const stringsName = "xl/sharedStrings.xml";
  const files = extract(workbook, [workbookName, relationshipsName, stringsName]);
  const sheets = xml(files, workbookName).getElementsByTagNameNS(SHEET_NS, "sheet");
  const sheet = Array.from(sheets).find((item) => item.getAttribute("name").trim().toLowerCase() === "key health value definition");
  if (!sheet) throw new Error("Key health value definition worksheet not found");
  const id = sheet.getAttributeNS(REL_NS, "id");
  const relationships = xml(files, relationshipsName).getElementsByTagNameNS("*", "Relationship");
  const relationship = Array.from(relationships).find((item) => item.getAttribute("Id") === id);
  const target = relationship?.getAttribute("Target") || "";
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) throw new Error("Invalid description worksheet location");
  const worksheet = xml(extract(workbook, [path]), path);
  const strings = files[stringsName] ? Array.from(
    xml(files, stringsName).getElementsByTagNameNS(SHEET_NS, "si"),
    (item) => Array.from(item.getElementsByTagNameNS(SHEET_NS, "t"), (element) => element.textContent).join(""),
  ) : [];
  const rows = Array.from(worksheet.getElementsByTagNameNS(SHEET_NS, "row"), (row) => {
    const cells = new Map();
    for (const cell of row.getElementsByTagNameNS(SHEET_NS, "c")) {
      const column = cell.getAttribute("r").match(/^[A-Z]+/)?.[0];
      if (column) cells.set(column, cellText(cell, strings).trim());
    }
    return cells;
  });
  const header = rows.shift();
  const keyColumn = Array.from(header || []).find(([, text]) => text.toLowerCase() === "definition of data dimension key")?.[0];
  const descriptionColumn = Array.from(header || []).find(([, text]) => text.toLowerCase() === "remarks")?.[0];
  if (!keyColumn || !descriptionColumn) throw new Error("Description worksheet has unexpected columns");
  const descriptions = METRICS.map(() => []);
  for (const row of rows) {
    const key = row.get(keyColumn);
    const text = row.get(descriptionColumn);
    const index = metricIndexForKey(key);
    if (index === undefined || !text) continue;
    if (!descriptions[index].some((item) => item.key === key && item.text === text)) descriptions[index].push({ key, text });
  }
  return descriptions;
}
