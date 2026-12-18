// Shared DMF-16 parser for Supabase Edge Functions (Deno).
// Same logic as the verified browser parser (web/src/lib/parser.js, from the standalone app).
// Kept as plain JavaScript syntax so it stays identical; the .ts extension lets Deno import it directly.
// @ts-nocheck
export const ConcreteParser = (function () {
  "use strict";

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatIsoDate(y, m, d) {
    if (!y || !m || !d) return null;
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return y + "-" + pad2(m) + "-" + pad2(d);
  }

  /**
   * Parse a date from a SheetJS cell object, Date, serial number, or string.
   * Avoids local-timezone shift on Excel date serials by using XLSX.SSF.parse_date_code.
   */
  function parseDateCell(cell, XLSX) {
    if (!cell) return null;

    // Numeric Excel serial date
    if (cell.t === "n" && typeof cell.v === "number" && cell.v > 20000 && cell.v < 100000) {
      if (XLSX && XLSX.SSF && typeof XLSX.SSF.parse_date_code === "function") {
        var parsed = XLSX.SSF.parse_date_code(cell.v);
        if (parsed && parsed.y && parsed.m && parsed.d) {
          return formatIsoDate(parsed.y, parsed.m, parsed.d);
        }
      }
    }

    // JS Date object (if caller passed cellDates: true)
    if (cell.v instanceof Date && !isNaN(cell.v.getTime())) {
      return formatIsoDate(
        cell.v.getUTCFullYear(),
        cell.v.getUTCMonth() + 1,
        cell.v.getUTCDate()
      );
    }

    // Formatted string or text value
    var text = typeof cell.w === "string" && cell.w.trim() ? cell.w.trim() : String(cell.v || "").trim();
    return parseDateString(text);
  }

  function parseDateString(text) {
    if (!text) return null;
    var s = String(text).trim();

    // YYYY-MM-DD or YYYY/MM/DD
    var iso = s.match(/\b(20\d{2})[-\/](0?\d|1[0-2])[-\/](0?\d|[12]\d|3[01])\b/);
    if (iso) {
      return formatIsoDate(parseInt(iso[1], 10), parseInt(iso[2], 10), parseInt(iso[3], 10));
    }

    // MM/DD/YYYY or MM/DD/YY or MM-DD-YYYY
    var us = s.match(/\b(0?[1-9]|1[0-2])[\/\-._](0?[1-9]|[12]\d|3[01])[\/\-._](20\d{2}|\d{2})\b/);
    if (us) {
      return formatIsoDate(parseInt(us[3], 10), parseInt(us[1], 10), parseInt(us[2], 10));
    }

    // Fallback: Month name e.g. Dec 17, 2026
    var parsed = Date.parse(s);
    if (!isNaN(parsed)) {
      var dt = new Date(parsed);
      return formatIsoDate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
    }
    return null;
  }

  /**
   * Normalize informal release time strings ('10am', '130pm', '12pm', '9:15 AM', '13:30')
   * into minutes since midnight for sorting. Returns null if unparseable.
   */
  function parseTimeToMinutes(raw) {
    if (raw === null || raw === undefined) return null;
    var s = String(raw).trim().toLowerCase();
    if (!s || s === "na" || s === "n/a" || s === "tbd") return null;

    // Match patterns like 10am, 130pm, 1:30pm, 12:00 pm, 930 am, 14:00
    var m = s.match(/^(\d{1,4})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|a|p)?$/);
    if (!m) {
      // Try finding first time token inside a longer string like "9am / 11am"
      m = s.match(/(\d{1,4})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)/);
      if (!m) return null;
    }

    var hours = 0;
    var mins = 0;
    var numStr = m[1];
    var explicitMins = m[2];
    var meridiem = m[3] ? m[3][0] : null; // 'a' or 'p'

    if (explicitMins !== undefined) {
      hours = parseInt(numStr, 10);
      mins = parseInt(explicitMins, 10);
    } else if (numStr.length <= 2) {
      hours = parseInt(numStr, 10);
      mins = 0;
    } else if (numStr.length === 3) {
      // e.g. '130' -> 1:30, '930' -> 9:30
      hours = parseInt(numStr.slice(0, 1), 10);
      mins = parseInt(numStr.slice(1), 10);
    } else {
      // e.g. '1030' -> 10:30
      hours = parseInt(numStr.slice(0, 2), 10);
      mins = parseInt(numStr.slice(2), 10);
    }

    if (mins < 0 || mins > 59 || hours < 0 || hours > 23) return null;

    if (meridiem === "p") {
      if (hours < 12) hours += 12;
    } else if (meridiem === "a") {
      if (hours === 12) hours = 0;
    }
    return hours * 60 + mins;
  }

  function cellText(ws, r, c, XLSX) {
    var addr = XLSX.utils.encode_cell({ r: r, c: c });
    var cell = ws[addr];
    if (!cell) return "";
    if (typeof cell.w === "string") return cell.w.trim();
    if (cell.v === null || cell.v === undefined) return "";
    return String(cell.v).trim();
  }

  function getRawCell(ws, r, c, XLSX) {
    var addr = XLSX.utils.encode_cell({ r: r, c: c });
    return ws[addr] || null;
  }

  /**
   * Locate the DMF-16 table header row by matching expected column labels.
   */
  function findHeaderRow(ws, range, XLSX) {
    var maxR = Math.min(range.e.r, 30);
    var maxC = Math.min(range.e.c, 15);

    for (var r = range.s.r; r <= maxR; r++) {
      var colMap = {};
      var hits = 0;
      for (var c = range.s.c; c <= maxC; c++) {
        var txt = cellText(ws, r, c, XLSX).toLowerCase().replace(/\s+/g, " ");
        if (!txt) continue;
        if (txt.includes("contractor")) {
          colMap.contractor = c;
          hits++;
        } else if (txt.includes("yard")) {
          colMap.yards = c;
          hits++;
        } else if (txt.includes("class")) {
          colMap.concreteClass = c;
          hits++;
        } else if (txt.includes("release") || txt.includes("time")) {
          colMap.releaseTime = c;
          hits++;
        } else if (txt.includes("location") || txt.includes("delivery")) {
          colMap.location = c;
          hits++;
        } else if (txt.includes("contract") || txt.includes("permit") || txt.includes("development")) {
          colMap.contractPermit = c;
          hits++;
        } else if (txt.includes("mix")) {
          colMap.mixId = c;
          hits++;
        }
      }
      if (hits >= 3 && colMap.contractor !== undefined) {
        return { rowIndex: r, colMap: colMap };
      }
    }
    return null;
  }

  function findMetadata(ws, range, headerRowIndex, XLSX) {
    var facility = "";
    var date = null;
    var maxR = Math.min(headerRowIndex > 0 ? headerRowIndex - 1 : 12, range.e.r);
    var maxC = Math.min(range.e.c, 12);

    for (var r = range.s.r; r <= maxR; r++) {
      for (var c = range.s.c; c <= maxC; c++) {
        var txt = cellText(ws, r, c, XLSX).toLowerCase();
        if (!txt) continue;

        if (!facility && (txt.includes("production facility") || txt === "facility:" || txt === "producer:")) {
          // Check adjacent cells to the right
          for (var cc = c + 1; cc <= Math.min(c + 4, maxC); cc++) {
            var val = cellText(ws, r, cc, XLSX);
            if (val && !val.toLowerCase().startsWith("date")) {
              facility = val;
              break;
            }
          }
        }

        if (!date && (txt === "date:" || txt === "date" || txt.startsWith("date:"))) {
          // Check inline text after "Date:"
          var afterColon = cellText(ws, r, c, XLSX).replace(/^date\s*:\s*/i, "").trim();
          if (afterColon) {
            date = parseDateString(afterColon);
          }
          if (!date) {
            for (var dc = c + 1; dc <= Math.min(c + 3, maxC); dc++) {
              var raw = getRawCell(ws, r, dc, XLSX);
              var d = parseDateCell(raw, XLSX);
              if (d) {
                date = d;
                break;
              }
            }
          }
        }
      }
    }

    // Standard DMF-16 fallback cells B7 / G7
    if (!facility) {
      facility = cellText(ws, 6, 1, XLSX);
    }
    if (!date) {
      date = parseDateCell(getRawCell(ws, 6, 6, XLSX), XLSX);
    }

    return { facility: facility.trim(), date: date };
  }

  function isNotesMarker(txt) {
    var lower = txt.toLowerCase().trim();
    return lower === "notes:" || lower === "notes" || lower.startsWith("notes:");
  }

  function isFooterMarker(txt) {
    var lower = txt.toLowerCase().trim();
    return lower.startsWith("dmf-16") || lower.startsWith("dmf 16");
  }

  function parseSheet(ws, rawSheetName, XLSX) {
    var tabName = String(rawSheetName || "").trim();
    if (!ws || !ws["!ref"]) {
      return {
        rawSheetName: rawSheetName,
        tabName: tabName,
        facility: "",
        date: null,
        orders: [],
        notes: "",
        isEmpty: true,
        isDmf16: false
      };
    }

    var range = XLSX.utils.decode_range(ws["!ref"]);
    var header = findHeaderRow(ws, range, XLSX);
    if (!header) {
      return {
        rawSheetName: rawSheetName,
        tabName: tabName,
        facility: "",
        date: null,
        orders: [],
        notes: "",
        isEmpty: true,
        isDmf16: false
      };
    }

    var meta = findMetadata(ws, range, header.rowIndex, XLSX);
    var colMap = header.colMap;
    var orders = [];
    var notesStartRow = -1;
    var inlineNote = "";

    for (var r = header.rowIndex + 1; r <= range.e.r; r++) {
      var firstColText = cellText(ws, r, colMap.contractor, XLSX);
      var colAText = cellText(ws, r, 0, XLSX);

      if (isNotesMarker(colAText) || isNotesMarker(firstColText)) {
        notesStartRow = r;
        var markerText = isNotesMarker(colAText) ? colAText : firstColText;
        var after = markerText.replace(/^notes\s*:?\s*/i, "").trim();
        if (after) inlineNote = after;
        // Also check adjacent cells on the Notes: row
        for (var nc = 1; nc <= Math.min(range.e.c, 10); nc++) {
          var adj = cellText(ws, r, nc, XLSX);
          if (adj) inlineNote = inlineNote ? inlineNote + " " + adj : adj;
        }
        break;
      }

      if (isFooterMarker(colAText) || isFooterMarker(firstColText)) {
        break;
      }

      var contractor = colMap.contractor !== undefined ? cellText(ws, r, colMap.contractor, XLSX) : "";
      var yards = colMap.yards !== undefined ? cellText(ws, r, colMap.yards, XLSX) : "";
      var concreteClass = colMap.concreteClass !== undefined ? cellText(ws, r, colMap.concreteClass, XLSX) : "";
      var releaseTime = colMap.releaseTime !== undefined ? cellText(ws, r, colMap.releaseTime, XLSX) : "";
      var location = colMap.location !== undefined ? cellText(ws, r, colMap.location, XLSX) : "";
      var contractPermit = colMap.contractPermit !== undefined ? cellText(ws, r, colMap.contractPermit, XLSX) : "";
      var mixId = colMap.mixId !== undefined ? cellText(ws, r, colMap.mixId, XLSX) : "";

      // Skip completely empty rows
      if (!contractor && !yards && !concreteClass && !releaseTime && !location && !contractPermit && !mixId) {
        continue;
      }

      orders.push({
        rowNumber: r + 1,
        contractor: contractor,
        yards: yards,
        concreteClass: concreteClass,
        releaseTime: releaseTime,
        releaseTimeMinutes: parseTimeToMinutes(releaseTime),
        location: location,
        contractPermit: contractPermit,
        mixId: mixId
      });
    }

    // Collect Notes block between Notes: row and DMF-16 footer
    var noteLines = [];
    if (inlineNote) noteLines.push(inlineNote);
    if (notesStartRow >= 0) {
      var notesEnd = Math.min(range.e.r, notesStartRow + 15);
      for (var nr = notesStartRow + 1; nr <= notesEnd; nr++) {
        var lineParts = [];
        var hitFooter = false;
        for (var c2 = 0; c2 <= Math.min(range.e.c, 10); c2++) {
          var t = cellText(ws, nr, c2, XLSX);
          if (!t) continue;
          if (isFooterMarker(t)) {
            hitFooter = true;
            break;
          }
          lineParts.push(t);
        }
        if (hitFooter) break;
        if (lineParts.length > 0) {
          noteLines.push(lineParts.join(" "));
        }
      }
    }

    var notesText = noteLines.join("\n").trim();
    var isEmpty = orders.length === 0 && !notesText;

    return {
      rawSheetName: rawSheetName,
      tabName: tabName,
      facility: meta.facility,
      date: meta.date,
      orders: orders,
      notes: notesText,
      isEmpty: isEmpty,
      isDmf16: true
    };
  }

  /**
   * Parse an entire DMF-16 Excel workbook (.xlsx or .xls).
   * @param {object} XLSX - SheetJS library reference
   * @param {ArrayBuffer|Uint8Array|string} data - Workbook bytes (or base64 if isBase64=true)
   * @param {string} fileName - Original filename
   * @param {object} [opts] - { isBase64?: boolean }
   */
  function parseWorkbook(XLSX, data, fileName, opts) {
    if (!XLSX || typeof XLSX.read !== "function") {
      throw new Error("SheetJS (XLSX) library is required.");
    }
    var readOpts = {
      type: opts && opts.isBase64 ? "base64" : "array",
      cellDates: false,
      cellNF: true,
      cellText: true
    };
    var wb = XLSX.read(data, readOpts);

    var tabs = [];
    var firstTabDate = null;
    var firstFacility = "";

    for (var i = 0; i < wb.SheetNames.length; i++) {
      var name = wb.SheetNames[i];
      var ws = wb.Sheets[name];
      var parsed = parseSheet(ws, name, XLSX);
      if (parsed.date && !firstTabDate) firstTabDate = parsed.date;
      if (parsed.facility && !firstFacility) firstFacility = parsed.facility;
      tabs.push(parsed);
    }

    var fileNameDate = parseDateString(fileName || "");
    var detectedDate = firstTabDate || fileNameDate || null;
    var dateSource = firstTabDate ? "sheet" : (fileNameDate ? "filename" : "none");

    // Apply fallback date and facility to tabs missing them
    for (var j = 0; j < tabs.length; j++) {
      if (!tabs[j].date && detectedDate) {
        tabs[j].date = detectedDate;
      }
      if (!tabs[j].facility && firstFacility) {
        tabs[j].facility = firstFacility;
      }
    }

    var activeTabs = tabs.filter(function (t) { return !t.isEmpty; });
    var emptyTabs = tabs.filter(function (t) { return t.isEmpty; });
    var totalOrders = activeTabs.reduce(function (sum, t) { return sum + t.orders.length; }, 0);

    return {
      fileName: fileName || "workbook.xlsx",
      detectedDate: detectedDate,
      dateSource: dateSource,
      facility: firstFacility,
      tabs: tabs,
      activeTabs: activeTabs,
      emptyTabs: emptyTabs,
      totalOrders: totalOrders
    };
  }

  return {
    parseWorkbook: parseWorkbook,
    parseSheet: parseSheet,
    parseTimeToMinutes: parseTimeToMinutes,
    parseDateString: parseDateString,
    parseDateCell: parseDateCell
  };
})();
export default ConcreteParser;
