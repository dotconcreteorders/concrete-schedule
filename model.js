// Adapted from standalone concrete-schedule-app/src/model.js (UMD wrapper removed).
const ConcreteStore = (function () {
"use strict";
  "use strict";

  var STORAGE_KEY = "deldot_concrete_schedule_v1";
  var SCHEMA_VERSION = 1;
  var IDB_NAME = "deldot_concrete_fs_v1";
  var IDB_STORE = "handles";

  function makeId(prefix) {
    return (prefix || "id") + "_" + Math.random().toString(36).slice(2, 9) + "_" + Date.now().toString(36);
  }

  function normKey(s) {
    return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function todayIso() {
    var d = new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }


  // ---- Hosted-app email / notification settings (editable in Settings) ----
  function defaultNotificationSettings() {
    return {
      distributionEmails: [],
      recipientMode: "all",
      sourceMailboxNote: "",
      allowedForwarders: [],
      dispatchEnabled: false,
      dispatchTime: "17:00",
      dispatchTimezone: "America/New_York",
      emailEnabled: true,
      smsEnabled: false
    };
  }

  function cleanEmailList(arr) {
    var seen = {};
    var out = [];
    (Array.isArray(arr) ? arr : String(arr || "").split(/[\s,;]+/)).forEach(function (e) {
      var t = String(e || "").trim();
      if (!t) return;
      var k = t.toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      out.push(t);
    });
    return out;
  }

  function normalizeNotificationSettings(n) {
    var d = defaultNotificationSettings();
    if (!n || typeof n !== "object") return d;
    d.distributionEmails = cleanEmailList(n.distributionEmails);
    d.recipientMode = n.recipientMode === "assigned" ? "assigned" : "all";
    d.sourceMailboxNote = typeof n.sourceMailboxNote === "string" ? n.sourceMailboxNote : "";
    d.allowedForwarders = cleanEmailList(n.allowedForwarders);
    d.dispatchEnabled = n.dispatchEnabled === true;
    d.dispatchTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(n.dispatchTime || "")) ? n.dispatchTime : "17:00";
    d.dispatchTimezone = typeof n.dispatchTimezone === "string" && n.dispatchTimezone ? n.dispatchTimezone : "America/New_York";
    d.emailEnabled = n.emailEnabled !== false;
    d.smsEnabled = n.smsEnabled === true;
    return d;
  }

  function createDefaultState() {
    var seededPlants = [
      { id: "plant_heritage_wilmington", name: "Heritage - Wilmington", producer: "Heritage Concrete", phone: "", order: 0 },
      { id: "plant_heritage_middletown", name: "Heritage - Middletown", producer: "Heritage Concrete", phone: "", order: 1 },
      { id: "plant_heritage_dover", name: "Heritage - Dover", producer: "Heritage Concrete", phone: "", order: 2 },
      { id: "plant_heritage_seaford", name: "Heritage - Seaford", producer: "Heritage Concrete", phone: "", order: 3 },
      { id: "plant_heritage_lincoln", name: "Heritage - Lincoln", producer: "Heritage Concrete", phone: "", order: 4 },
      { id: "plant_heritage_avondale", name: "Heritage - Avondale", producer: "Heritage Concrete", phone: "", order: 5 }
    ];

    var seededMappings = [
      { id: "map_heritage_wilmington", facility: "Heritage Concrete", tabName: "Wilmington", plantId: "plant_heritage_wilmington" },
      { id: "map_heritage_middletown", facility: "Heritage Concrete", tabName: "Middletown", plantId: "plant_heritage_middletown" },
      { id: "map_heritage_dover", facility: "Heritage Concrete", tabName: "Dover", plantId: "plant_heritage_dover" },
      { id: "map_heritage_seaford", facility: "Heritage Concrete", tabName: "Seaford", plantId: "plant_heritage_seaford" },
      { id: "map_heritage_lincoln", facility: "Heritage Concrete", tabName: "Lincoln", plantId: "plant_heritage_lincoln" },
      { id: "map_heritage_avondale", facility: "Heritage Concrete", tabName: "Avondale", plantId: "plant_heritage_avondale" }
    ];

    return {
      schemaVersion: SCHEMA_VERSION,
      plants: seededPlants,
      tabMappings: seededMappings,
      roster: {
        techs: [],
        vehicles: []
      },
      notifications: defaultNotificationSettings(),
      classRules: {},
      schedules: {},
      importHistory: [],
      ui: {
        lastSelectedDate: todayIso()
      }
    };
  }

  function normalizeState(raw) {
    var def = createDefaultState();
    if (!raw || typeof raw !== "object") return def;
    var state = {
      schemaVersion: SCHEMA_VERSION,
      plants: Array.isArray(raw.plants) ? raw.plants : def.plants,
      tabMappings: Array.isArray(raw.tabMappings) ? raw.tabMappings : def.tabMappings,
      roster: {
        techs: (raw.roster && Array.isArray(raw.roster.techs) ? raw.roster.techs : []).map(function (t) {
          // Migrate older v1 backups/saved data that predate the email/phone fields.
          var copy = Object.assign({}, t);
          copy.email = typeof copy.email === "string" ? copy.email.trim() : "";
          copy.phone = typeof copy.phone === "string" ? copy.phone.trim() : "";
          return copy;
        }),
        vehicles: raw.roster && Array.isArray(raw.roster.vehicles) ? raw.roster.vehicles : []
      },
      notifications: normalizeNotificationSettings(raw.notifications),
      classRules: raw.classRules && typeof raw.classRules === "object" ? raw.classRules : {},
      schedules: raw.schedules && typeof raw.schedules === "object" ? raw.schedules : {},
      importHistory: Array.isArray(raw.importHistory) ? raw.importHistory : [],
      ui: {
        lastSelectedDate: (raw.ui && raw.ui.lastSelectedDate) ? raw.ui.lastSelectedDate : todayIso()
      }
    };
    state.plants.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    state.plants.forEach(function (p, i) { p.order = i; });
    return state;
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      return createDefaultState();
    }
  }

  function saveState(state) {
    state.schemaVersion = SCHEMA_VERSION;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function ensureDay(state, date) {
    if (!state.schedules[date]) {
      state.schedules[date] = {
        date: date,
        comments: "",
        notes: [],
        rows: {}
      };
    }
    var day = state.schedules[date];
    if (!Array.isArray(day.notes)) day.notes = [];
    if (!day.rows || typeof day.rows !== "object") day.rows = {};
    return day;
  }

  function ensurePlantRow(state, date, plantId) {
    var day = ensureDay(state, date);
    if (!day.rows[plantId]) {
      day.rows[plantId] = {
        leaveTime: "",
        noStateWork: false,
        techIds: [],
        vehicleId: "",
        vehicleOverride: false,
        importedOrders: [],
        manualOrders: [],
        hiddenOrderIds: []
      };
    }
    var row = day.rows[plantId];
    if (!Array.isArray(row.techIds)) row.techIds = [];
    if (!Array.isArray(row.importedOrders)) row.importedOrders = [];
    if (!Array.isArray(row.manualOrders)) row.manualOrders = [];
    if (!Array.isArray(row.hiddenOrderIds)) row.hiddenOrderIds = [];
    return row;
  }

  function findMapping(state, facility, tabName) {
    var fKey = normKey(facility);
    var tKey = normKey(tabName);
    for (var i = 0; i < state.tabMappings.length; i++) {
      var m = state.tabMappings[i];
      if (normKey(m.facility) === fKey && normKey(m.tabName) === tKey) {
        // Verify plant still exists
        var exists = state.plants.some(function (p) { return p.id === m.plantId; });
        if (exists) return m;
      }
    }
    // Secondary fallback: match by tabName alone if facility was blank
    if (!fKey) {
      for (var j = 0; j < state.tabMappings.length; j++) {
        var m2 = state.tabMappings[j];
        if (normKey(m2.tabName) === tKey && state.plants.some(function (p) { return p.id === m2.plantId; })) {
          return m2;
        }
      }
    }
    return null;
  }

  function setTabMapping(state, facility, tabName, plantId) {
    var fKey = normKey(facility);
    var tKey = normKey(tabName);
    for (var i = 0; i < state.tabMappings.length; i++) {
      var m = state.tabMappings[i];
      if (normKey(m.facility) === fKey && normKey(m.tabName) === tKey) {
        m.facility = String(facility || "").trim();
        m.tabName = String(tabName || "").trim();
        m.plantId = plantId;
        return m;
      }
    }
    var created = {
      id: makeId("map"),
      facility: String(facility || "").trim(),
      tabName: String(tabName || "").trim(),
      plantId: plantId
    };
    state.tabMappings.push(created);
    return created;
  }

  function addPlant(state, name, producer, phone) {
    var plant = {
      id: makeId("plant"),
      name: String(name || "").trim(),
      producer: String(producer || "").trim(),
      phone: String(phone || "").trim(),
      order: state.plants.length
    };
    state.plants.push(plant);
    return plant;
  }

  function addTech(state, name, defaultVehicleId, email, phone) {
    var tech = {
      id: makeId("tech"),
      name: String(name || "").trim(),
      defaultVehicleId: defaultVehicleId || "",
      email: String(email || "").trim(),
      phone: String(phone || "").trim(),
      active: true
    };
    state.roster.techs.push(tech);
    return tech;
  }

  function findVehicleByLabel(state, label) {
    var k = normKey(label);
    return state.roster.vehicles.find(function (v) { return normKey(v.label) === k; }) || null;
  }

  function ensureVehicleByLabel(state, label) {
    var lbl = String(label || "").trim();
    if (!lbl) return "";
    var existing = findVehicleByLabel(state, lbl);
    if (existing) return existing.id;
    var created = { id: makeId("veh"), label: lbl, notes: "", active: true };
    state.roster.vehicles.push(created);
    return created.id;
  }

  function isEmailLike(s) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || "").trim());
  }

  function isPhoneLike(s) {
    var t = String(s || "").trim();
    return !!t && /^[\d\s().+\-x]+$/i.test(t) && (t.match(/\d/g) || []).length >= 7;
  }

  /**
   * Split one bulk-paste line on commas, semicolons, or tabs (quotes respected).
   */
  function splitBulkLine(line) {
    var s = String(line || "");
    var sep = s.indexOf("\t") !== -1 ? "\t" : (s.indexOf(",") === -1 && s.indexOf(";") !== -1 ? ";" : ",");
    var out = [];
    var cur = "";
    var inQ = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === sep && !inQ) { out.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  /**
   * Parse bulk-pasted technician lines.
   * Supported: "Name", "Name, Default Vehicle", "Name, Default Vehicle, Email, Phone",
   * plus tolerant variants "Name, Email", "Name, Email, Phone", "Name, Phone", "Name, Vehicle, Email".
   * Returns [{ name, vehicleLabel, email, phone }].
   */
  function parseBulkTechLines(text) {
    return String(text || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (line) {
      var parts = splitBulkLine(line);
      var entry = { name: parts[0] || "", vehicleLabel: "", email: "", phone: "" };
      var rest = parts.slice(1);
      if (rest.length === 0) return entry;
      if (rest.length === 1) {
        if (isEmailLike(rest[0])) entry.email = rest[0];
        else if (isPhoneLike(rest[0])) entry.phone = rest[0];
        else entry.vehicleLabel = rest[0];
        return entry;
      }
      // Two or more extra fields: positional Vehicle, Email, Phone, with tolerance if vehicle omitted.
      if (isEmailLike(rest[0]) || (isPhoneLike(rest[0]) && !isEmailLike(rest[1]))) {
        entry.email = isEmailLike(rest[0]) ? rest[0] : "";
        var ph = rest.filter(isPhoneLike)[0] || "";
        entry.phone = ph;
        return entry;
      }
      entry.vehicleLabel = rest[0];
      if (rest[1]) {
        if (isPhoneLike(rest[1]) && !isEmailLike(rest[1])) entry.phone = rest[1];
        else entry.email = rest[1];
      }
      if (rest[2]) entry.phone = rest[2];
      return entry;
    }).filter(function (e) { return !!e.name; });
  }

  /**
   * Stable order fingerprint so hiddenOrderIds can survive re-import of the same sheet.
   */
  function orderSignature(o) {
    return [
      normKey(o.sourceKey),
      normKey(o.contractor),
      normKey(o.yards),
      normKey(o.concreteClass),
      normKey(o.releaseTime),
      normKey(o.mixId)
    ].join("|");
  }

  /**
   * Apply a parsed workbook's tabs to the schedule for targetDate.
   * Re-importing the same (facility, tabName, targetDate) replaces previous importedOrders
   * for that source while keeping manual edits (leaveTime, techIds, vehicleId, manualOrders, comments).
   *
   * @param {object} state
   * @param {object} parsedWorkbook - output from ConcreteParser.parseWorkbook
   * @param {string} targetDate - YYYY-MM-DD
   * @param {object} tabToPlantId - map of tabName -> plantId (or null to skip)
   * @param {object} [fileMeta] - { lastModified?: number }
   */
  function applyParsedWorkbook(state, parsedWorkbook, targetDate, tabToPlantId, fileMeta) {
    var day = ensureDay(state, targetDate);
    var nowIso = new Date().toISOString();
    var tabsImported = 0;
    var ordersImported = 0;
    var replacedSources = 0;
    var notesImported = 0;

    for (var i = 0; i < parsedWorkbook.tabs.length; i++) {
      var tab = parsedWorkbook.tabs[i];
      if (tab.isEmpty) continue;

      var plantId = tabToPlantId[tab.tabName];
      if (!plantId) continue;

      var row = ensurePlantRow(state, targetDate, plantId);
      var sourceKey = normKey(tab.facility) + "::" + normKey(tab.tabName);

      // Remember signatures of previously hidden orders from this source
      var previouslyHiddenSigs = {};
      row.importedOrders.forEach(function (ord) {
        if (ord.sourceKey === sourceKey && row.hiddenOrderIds.indexOf(ord.id) !== -1) {
          previouslyHiddenSigs[orderSignature(ord)] = true;
        }
      });

      var prevCount = row.importedOrders.filter(function (o) { return o.sourceKey === sourceKey; }).length;
      if (prevCount > 0) replacedSources++;

      // Remove old orders from the same (facility, tabName)
      var removedIds = {};
      row.importedOrders = row.importedOrders.filter(function (o) {
        if (o.sourceKey === sourceKey) {
          removedIds[o.id] = true;
          return false;
        }
        return true;
      });
      row.hiddenOrderIds = row.hiddenOrderIds.filter(function (id) { return !removedIds[id]; });

      // Insert fresh orders
      tab.orders.forEach(function (o, idx) {
        var ord = {
          id: makeId("ord"),
          sourceKey: sourceKey,
          sourceFile: parsedWorkbook.fileName,
          facility: tab.facility,
          tabName: tab.tabName,
          contractor: o.contractor,
          yards: o.yards,
          concreteClass: o.concreteClass,
          releaseTime: o.releaseTime,
          releaseTimeMinutes: o.releaseTimeMinutes,
          location: o.location,
          contractPermit: o.contractPermit,
          mixId: o.mixId,
          importIndex: idx,
          isManual: false
        };
        row.importedOrders.push(ord);
        ordersImported++;

        // Auto-discover concrete class rules
        if (o.concreteClass) {
          var cls = o.concreteClass.trim();
          if (cls && !state.classRules[cls]) {
            state.classRules[cls] = "show";
          }
        }

        // Preserve hidden state if identical order was hidden before
        if (previouslyHiddenSigs[orderSignature(ord)]) {
          row.hiddenOrderIds.push(ord.id);
        }
      });

      // Replace or add DMF-16 notes for this (facility, tabName)
      day.notes = day.notes.filter(function (n) { return n.sourceKey !== sourceKey; });
      if (tab.notes && tab.notes.trim()) {
        day.notes.push({
          id: makeId("note"),
          sourceKey: sourceKey,
          facility: tab.facility,
          tabName: tab.tabName,
          plantId: plantId,
          text: tab.notes.trim(),
          sourceFile: parsedWorkbook.fileName,
          importedAt: nowIso
        });
        notesImported++;
      }

      tabsImported++;
    }

    state.importHistory.unshift({
      id: makeId("imp"),
      fileName: parsedWorkbook.fileName,
      lastModified: fileMeta && typeof fileMeta.lastModified === "number" ? fileMeta.lastModified : null,
      importedAt: nowIso,
      targetDate: targetDate,
      orderCount: ordersImported,
      tabsImported: tabsImported,
      notesImported: notesImported
    });
    if (state.importHistory.length > 100) {
      state.importHistory = state.importHistory.slice(0, 100);
    }

    state.ui.lastSelectedDate = targetDate;

    return {
      fileName: parsedWorkbook.fileName,
      targetDate: targetDate,
      tabsImported: tabsImported,
      ordersImported: ordersImported,
      replacedSources: replacedSources,
      notesImported: notesImported,
      emptyTabCount: parsedWorkbook.emptyTabs.length
    };
  }

  function isFileAlreadyImported(state, fileName, lastModified) {
    return state.importHistory.some(function (h) {
      return h.fileName === fileName && h.lastModified === lastModified;
    });
  }

  function getDatesWithData(state) {
    var dates = [];
    Object.keys(state.schedules).forEach(function (date) {
      var day = state.schedules[date];
      if (!day) return;
      var hasContent = !!(day.comments && day.comments.trim()) || (day.notes && day.notes.length > 0);
      if (!hasContent && day.rows) {
        var rowIds = Object.keys(day.rows);
        for (var i = 0; i < rowIds.length; i++) {
          var r = day.rows[rowIds[i]];
          if (
            (r.importedOrders && r.importedOrders.length > 0) ||
            (r.manualOrders && r.manualOrders.length > 0) ||
            (r.techIds && r.techIds.length > 0) ||
            r.vehicleId ||
            r.leaveTime ||
            r.noStateWork
          ) {
            hasContent = true;
            break;
          }
        }
      }
      if (hasContent) dates.push(date);
    });
    dates.sort().reverse();
    return dates;
  }

  function getClassRule(state, concreteClass) {
    if (!concreteClass) return "show";
    var cls = concreteClass.trim();
    if (state.classRules[cls]) return state.classRules[cls];
    // Case-insensitive match
    var lower = cls.toLowerCase();
    var keys = Object.keys(state.classRules);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return state.classRules[keys[i]];
    }
    return "show";
  }

  function getSortedOrdersForRow(row) {
    var combined = (row.importedOrders || []).concat(row.manualOrders || []);
    return combined.slice().sort(function (a, b) {
      var am = typeof a.releaseTimeMinutes === "number" ? a.releaseTimeMinutes : 99999;
      var bm = typeof b.releaseTimeMinutes === "number" ? b.releaseTimeMinutes : 99999;
      if (am !== bm) return am - bm;
      return (a.importIndex || 0) - (b.importIndex || 0);
    });
  }

  /**
   * Detect techs or vehicles assigned to more than one plant on the same day.
   */
  function getDayConflicts(state, date) {
    var techUsage = {};
    var vehicleUsage = {};
    var day = state.schedules[date];
    if (!day || !day.rows) {
      return { techConflicts: {}, vehicleConflicts: {}, hasConflicts: false };
    }

    state.plants.forEach(function (plant) {
      var row = day.rows[plant.id];
      if (!row || row.noStateWork) return;
      (row.techIds || []).forEach(function (tid) {
        if (!techUsage[tid]) techUsage[tid] = [];
        techUsage[tid].push(plant.name);
      });
      if (row.vehicleId) {
        if (!vehicleUsage[row.vehicleId]) vehicleUsage[row.vehicleId] = [];
        vehicleUsage[row.vehicleId].push(plant.name);
      }
    });

    var techConflicts = {};
    var vehicleConflicts = {};
    var hasConflicts = false;

    Object.keys(techUsage).forEach(function (tid) {
      if (techUsage[tid].length > 1) {
        techConflicts[tid] = techUsage[tid];
        hasConflicts = true;
      }
    });
    Object.keys(vehicleUsage).forEach(function (vid) {
      if (vehicleUsage[vid].length > 1) {
        vehicleConflicts[vid] = vehicleUsage[vid];
        hasConflicts = true;
      }
    });

    return {
      techConflicts: techConflicts,
      vehicleConflicts: vehicleConflicts,
      hasConflicts: hasConflicts
    };
  }

  function formatCompactOrder(o) {
    var parts = [];
    if (o.contractor) parts.push(o.contractor);
    if (o.yards) parts.push(o.yards);
    if (o.concreteClass) parts.push(o.concreteClass);
    if (o.releaseTime) parts.push(o.releaseTime);
    return parts.join(" ");
  }

  function csvEscape(val) {
    var s = String(val === null || val === undefined ? "" : val);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportDayCsv(state, date) {
    var day = state.schedules[date] || { comments: "", notes: [], rows: {} };
    var techMap = {};
    state.roster.techs.forEach(function (t) { techMap[t.id] = t.name; });
    var vehicleMap = {};
    state.roster.vehicles.forEach(function (v) { vehicleMap[v.id] = v.label; });

    var lines = [];
    lines.push(["Date", "Plant", "Phone", "Status", "Leave Time", "Orders / Yards", "Personnel", "Vehicle"].map(csvEscape).join(","));

    state.plants.forEach(function (plant) {
      var row = (day.rows && day.rows[plant.id]) || null;
      var status = row && row.noStateWork ? "No state work" : "";
      var leaveTime = row ? (row.leaveTime || "") : "";
      var ordersText = "";
      if (row && !row.noStateWork) {
        var visible = getSortedOrdersForRow(row).filter(function (o) {
          var hiddenByUser = row.hiddenOrderIds.indexOf(o.id) !== -1;
          var rule = getClassRule(state, o.concreteClass);
          return !hiddenByUser && rule !== "hide";
        });
        ordersText = visible.map(formatCompactOrder).join("; ");
      }
      var personnel = row ? (row.techIds || []).map(function (id) { return techMap[id] || id; }).join(", ") : "";
      var vehicle = row && row.vehicleId ? (vehicleMap[row.vehicleId] || row.vehicleId) : "";

      lines.push([date, plant.name, plant.phone || "", status, leaveTime, ordersText, personnel, vehicle].map(csvEscape).join(","));
    });

    if (day.comments && day.comments.trim()) {
      lines.push("");
      lines.push(["Comments", day.comments.trim()].map(csvEscape).join(","));
    }
    if (day.notes && day.notes.length > 0) {
      lines.push("");
      lines.push(["DMF-16 Notes", "Source", "Text"].map(csvEscape).join(","));
      day.notes.forEach(function (n) {
        lines.push(["Note", (n.facility ? n.facility + " - " : "") + n.tabName, n.text].map(csvEscape).join(","));
      });
    }

    return lines.join("\r\n");
  }

  function exportBackupJson(state) {
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      app: "ConcreteSectionDailySchedule",
      schemaVersion: SCHEMA_VERSION,
      data: state
    }, null, 2);
  }

  function parseBackupJson(jsonText) {
    var parsed = JSON.parse(jsonText);
    var raw = parsed && parsed.data ? parsed.data : parsed;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.plants)) {
      throw new Error("Invalid backup file: missing plants array.");
    }
    return normalizeState(raw);
  }

  // IndexedDB helpers for persisting File System Access API directory handle
  function openHandleDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function saveDirectoryHandle(handle) {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(handle, "intakeFolder");
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function loadDirectoryHandle() {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get("intakeFolder");
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    }).catch(function () { return null; });
  }

  function clearDirectoryHandle() {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete("intakeFolder");
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    }).catch(function () {});
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION,
    makeId: makeId,
    normKey: normKey,
    todayIso: todayIso,
    createDefaultState: createDefaultState,
    normalizeState: normalizeState,
    loadState: loadState,
    saveState: saveState,
    ensureDay: ensureDay,
    ensurePlantRow: ensurePlantRow,
    findMapping: findMapping,
    setTabMapping: setTabMapping,
    addPlant: addPlant,
    addTech: addTech,
    ensureVehicleByLabel: ensureVehicleByLabel,
    parseBulkTechLines: parseBulkTechLines,
    isEmailLike: isEmailLike,
    applyParsedWorkbook: applyParsedWorkbook,
    isFileAlreadyImported: isFileAlreadyImported,
    getDatesWithData: getDatesWithData,
    getClassRule: getClassRule,
    getSortedOrdersForRow: getSortedOrdersForRow,
    getDayConflicts: getDayConflicts,
    formatCompactOrder: formatCompactOrder,
    exportDayCsv: exportDayCsv,
    exportBackupJson: exportBackupJson,
    parseBackupJson: parseBackupJson,
    saveDirectoryHandle: saveDirectoryHandle,
    loadDirectoryHandle: loadDirectoryHandle,
    clearDirectoryHandle: clearDirectoryHandle,
    defaultNotificationSettings: defaultNotificationSettings,
    normalizeNotificationSettings: normalizeNotificationSettings,
    cleanEmailList: cleanEmailList
  };
})();
export default ConcreteStore;
