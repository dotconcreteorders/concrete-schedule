// Verifies the browser parser and the Edge Function parser against the sample DMF-16 workbook.
import fs from "fs";
import * as XLSX from "../web/node_modules/xlsx/xlsx.mjs";
import BrowserParser from "../web/src/lib/parser.js";
import DenoParser from "../supabase/functions/_shared/dmf16-parser.ts";

const file = "/workspace/concrete-app-inputs/sample-DMF-16-heritage.xlsx";
const bytes = new Uint8Array(fs.readFileSync(file));
let failures = 0;
const expect = (cond, msg) => { console.log((cond ? "PASS " : "FAIL ") + msg); if (!cond) failures++; };

for (const [label, P] of [["browser web/src/lib/parser.js", BrowserParser], ["edge supabase/functions/_shared/dmf16-parser.ts", DenoParser]]) {
  const r = P.parseWorkbook(XLSX, bytes, "sample-DMF-16-heritage.xlsx");
  console.log("\n== " + label);
  expect(r.detectedDate === "2026-12-17", "detected date 2026-12-17 (got " + r.detectedDate + ")");
  expect(r.facility === "Heritage Concrete", "facility Heritage Concrete");
  expect(r.totalOrders === 8, "8 orders total (got " + r.totalOrders + ")");
  const counts = Object.fromEntries(r.tabs.map((t) => [t.tabName, t.orders.length]));
  expect(JSON.stringify(counts) === JSON.stringify({ Wilmington: 3, Middletown: 0, Dover: 1, Seaford: 2, Lincoln: 2, Avondale: 0 }), "per-tab counts " + JSON.stringify(counts));
  expect(r.emptyTabs.map((t) => t.tabName).join(",") === "Middletown,Avondale", "Middletown & Avondale empty");
  expect(r.tabs.every((t) => t.date === "2026-12-17"), "every tab dated 2026-12-17");
  for (const t of r.activeTabs) for (const o of t.orders) console.log("   " + t.tabName.padEnd(11), [o.contractor, o.yards, o.concreteClass, o.releaseTime, "(" + o.releaseTimeMinutes + ")", o.location, o.contractPermit, o.mixId].join(" | "));
}
const a = JSON.stringify(BrowserParser.parseWorkbook(XLSX, bytes, "x.xlsx"));
const b = JSON.stringify(DenoParser.parseWorkbook(XLSX, bytes, "x.xlsx"));
expect(a === b, "browser and edge parsers produce identical output");
console.log(failures ? "\n" + failures + " FAILED" : "\nAll parser checks passed");
process.exit(failures ? 1 : 0);
