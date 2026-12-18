/**
 * Concrete Section Daily Schedule — UI Controller
 * Adapted from the standalone concrete-schedule-app/src/ui.js for the hosted
 * (GitHub Pages + Supabase) app. Persistence goes through a backend object
 * (DemoBackend or SupabaseBackend) passed to startApp().
 */
import * as XLSX from "xlsx";
import Store from "./lib/model.js";
import Parser from "./lib/parser.js";
import Notify from "./lib/notify.js";

const ConcreteUI = (function (root) {
  "use strict";

  var state = null;
  var selectedDate = null;
  var activeView = "schedule";
  var expandedOrderIds = {};
  var showHiddenByPlant = {};
  var openManualFormPlantId = null;
  var statusBanner = null; // { type: 'info'|'warn'|'danger', html: string }
  var pendingImports = []; // queue for Import Review modal
  var intakeFolderName = "";
  var intakeFolderHandle = null;

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDisplayDate(isoDate) {
    if (!isoDate) return "";
    var parts = isoDate.split("-");
    if (parts.length !== 3) return isoDate;
    var dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    if (isNaN(dt.getTime())) return isoDate;
    return dt.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric"
    });
  }

  function shiftDate(isoDate, deltaDays) {
    var parts = (isoDate || Store.todayIso()).split("-");
    var dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    dt.setDate(dt.getDate() + deltaDays);
    var y = dt.getFullYear();
    var m = String(dt.getMonth() + 1).padStart(2, "0");
    var d = String(dt.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  var backend = null;
  var saveChain = Promise.resolve();
  var saveTimer = null;
  var pendingSaveOpts = {};
  var dirty = false;
  var remoteChangedWhileEditing = false;
  var onSaveError = null;

  function doSave() {
    dirty = false;
    var opts = pendingSaveOpts;
    pendingSaveOpts = {};
    var snapshot = JSON.parse(JSON.stringify(state));
    saveChain = saveChain.then(function () {
      return backend.save(snapshot, opts);
    }).then(function () {
      setSaveIndicator("saved");
    }).catch(function (err) {
      setSaveIndicator("error");
      if (onSaveError) onSaveError(err);
      else setBanner("danger", "Could not save to the shared database: " + esc(err && err.message ? err.message : String(err)));
    });
    return saveChain;
  }

  function persist(opts) {
    state.ui.lastSelectedDate = selectedDate;
    if (opts && opts.replaceAll) pendingSaveOpts.replaceAll = true;
    dirty = true;
    setSaveIndicator("saving");
    if (saveTimer) clearTimeout(saveTimer);
    // Small debounce so typing in Comments / text fields doesn't write on every keystroke.
    saveTimer = setTimeout(doSave, opts && opts.immediate ? 0 : 350);
  }

  function setSaveIndicator(kind) {
    var el = document.getElementById("save-indicator");
    if (!el) return;
    el.textContent = kind === "saving" ? "Saving…" : kind === "error" ? "Save failed" : "Saved";
    el.className = "save-indicator " + kind;
  }

  function isEditing() {
    var a = document.activeElement;
    if (!a) return false;
    var tag = (a.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    return !!document.querySelector(".modal-backdrop.open");
  }

  /** Called when realtime/refresh brings newer data from the shared database. */
  function applyRemoteState(newState) {
    if (dirty || isEditing()) {
      remoteChangedWhileEditing = true;
      var b = document.getElementById("remote-change-banner");
      if (b) b.hidden = false;
      return;
    }
    var keepDate = selectedDate;
    state = newState;
    selectedDate = keepDate;
    renderScheduleView();
    if (activeView === "settings") renderSettingsView();
    if (document.getElementById("notify-modal").classList.contains("open")) renderNotifyModal();
  }

  function setBanner(type, html) {
    statusBanner = { type: type, html: html };
    renderBanner();
  }

  function clearBanner() {
    statusBanner = null;
    renderBanner();
  }

  function renderBanner() {
    var el = document.getElementById("status-banner-slot");
    if (!el) return;
    if (!statusBanner) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML =
      '<div class="banner banner-' + esc(statusBanner.type) + '">' +
      '<div>' + statusBanner.html + '</div>' +
      '<button type="button" class="banner-close" id="btn-close-banner" aria-label="Dismiss">&times;</button>' +
      '</div>';
    var closeBtn = document.getElementById("btn-close-banner");
    if (closeBtn) closeBtn.onclick = clearBanner;
  }

  function switchView(viewName) {
    activeView = viewName;
    ["schedule", "settings", "help"].forEach(function (v) {
      var sec = document.getElementById("view-" + v);
      var btn = document.querySelector('.nav-btn[data-view="' + v + '"]');
      if (sec) sec.classList.toggle("active", v === viewName);
      if (btn) btn.classList.toggle("active", v === viewName);
    });
    if (viewName === "schedule") renderScheduleView();
    if (viewName === "settings") renderSettingsView();
  }

  function supportsFolderSync() {
    return typeof window.showDirectoryPicker === "function";
  }

  function updateFolderSyncButtons() {
    var wrap = document.getElementById("folder-sync-wrap");
    if (!wrap) return;
    if (!supportsFolderSync()) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "inline-flex";
    var btn = document.getElementById("btn-sync-folder");
    if (btn) {
      btn.textContent = intakeFolderName ? "Sync Intake Folder (" + intakeFolderName + ")" : "Sync Intake Folder";
    }
  }

  // =========================================================
  // SCHEDULE VIEW RENDERING
  // =========================================================
  function renderScheduleView() {
    var dateInput = document.getElementById("schedule-date-input");
    if (dateInput) dateInput.value = selectedDate;

    var dateDisplay = document.getElementById("schedule-date-display");
    if (dateDisplay) dateDisplay.textContent = formatDisplayDate(selectedDate);

    var printDate = document.getElementById("print-header-date");
    if (printDate) printDate.textContent = formatDisplayDate(selectedDate);

    // Dates with data dropdown
    var datesSelect = document.getElementById("dates-with-data-select");
    if (datesSelect) {
      var dates = Store.getDatesWithData(state);
      var opts = ['<option value="">Dates with data (' + dates.length + ')</option>'];
      dates.forEach(function (d) {
        opts.push('<option value="' + esc(d) + '"' + (d === selectedDate ? " selected" : "") + '>' + esc(d) + " — " + esc(formatDisplayDate(d)) + '</option>');
      });
      datesSelect.innerHTML = opts.join("");
    }

    var day = Store.ensureDay(state, selectedDate);
    var conflicts = Store.getDayConflicts(state, selectedDate);

    // Conflict banner
    var conflictSlot = document.getElementById("conflict-banner-slot");
    if (conflictSlot) {
      if (conflicts.hasConflicts) {
        var msgs = [];
        var techMap = {};
        state.roster.techs.forEach(function (t) { techMap[t.id] = t.name; });
        var vehMap = {};
        state.roster.vehicles.forEach(function (v) { vehMap[v.id] = v.label; });

        Object.keys(conflicts.techConflicts).forEach(function (tid) {
          msgs.push("<strong>" + esc(techMap[tid] || tid) + "</strong> is assigned to: " + esc(conflicts.techConflicts[tid].join(", ")));
        });
        Object.keys(conflicts.vehicleConflicts).forEach(function (vid) {
          msgs.push("Vehicle <strong>" + esc(vehMap[vid] || vid) + "</strong> is assigned to: " + esc(conflicts.vehicleConflicts[vid].join(", ")));
        });
        conflictSlot.innerHTML =
          '<div class="banner banner-danger"><div><strong>Double-booking warning:</strong> ' +
          msgs.join(" &bull; ") +
          '</div></div>';
      } else {
        conflictSlot.innerHTML = "";
      }
    }

    // Active techs & vehicles lookup
    var activeTechs = state.roster.techs.filter(function (t) { return t.active !== false; });
    var allTechMap = {};
    state.roster.techs.forEach(function (t) { allTechMap[t.id] = t; });

    var activeVehicles = state.roster.vehicles.filter(function (v) { return v.active !== false; });
    var allVehMap = {};
    state.roster.vehicles.forEach(function (v) { allVehMap[v.id] = v; });

    var tbody = document.getElementById("schedule-tbody");
    if (!tbody) return;

    if (state.plants.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted);">No plants configured. Add plants in Settings &amp; Roster.</td></tr>';
    } else {
      var rowsHtml = state.plants.map(function (plant) {
        var row = Store.ensurePlantRow(state, selectedDate, plant.id);
        var allOrders = Store.getSortedOrdersForRow(row);
        var showHidden = !!showHiddenByPlant[plant.id];

        var hiddenCount = 0;
        var visibleOrders = [];
        allOrders.forEach(function (o) {
          var isUserHidden = row.hiddenOrderIds.indexOf(o.id) !== -1;
          var rule = Store.getClassRule(state, o.concreteClass);
          var isClassHidden = rule === "hide";
          var isHidden = isUserHidden || isClassHidden;
          if (isHidden) hiddenCount++;
          if (!isHidden || showHidden) {
            visibleOrders.push({ order: o, isUserHidden: isUserHidden, isClassHidden: isClassHidden, rule: rule });
          }
        });

        // Orders cell HTML
        var ordersHtml = "";
        if (row.noStateWork) {
          ordersHtml = '<div class="no-orders-muted">No state work</div>';
        } else {
          if (visibleOrders.length === 0) {
            ordersHtml = '<div class="no-orders-muted">No orders</div>';
          } else {
            ordersHtml = '<div class="orders-list">' + visibleOrders.map(function (item) {
              var o = item.order;
              var isExpanded = !!expandedOrderIds[o.id];
              var itemClasses = ["order-item"];
              if (item.rule === "flag") itemClasses.push("flagged");
              if (item.isUserHidden || item.isClassHidden) itemClasses.push("hidden-order");

              var badges = [];
              if (item.rule === "flag") badges.push('<span class="badge badge-flag">Flag</span>');
              if (o.isManual) badges.push('<span class="badge badge-manual">Manual</span>');
              if (item.isClassHidden) badges.push('<span class="badge badge-hidden">Class Hidden</span>');
              else if (item.isUserHidden) badges.push('<span class="badge badge-hidden">Hidden</span>');

              var compact = Store.formatCompactOrder(o) || "(blank order)";
              var detailHtml = "";
              if (isExpanded) {
                detailHtml =
                  '<dl class="order-details">' +
                  '<dt>Location / Use:</dt><dd>' + esc(o.location || "—") + '</dd>' +
                  '<dt>Contract / Permit:</dt><dd>' + esc(o.contractPermit || "—") + '</dd>' +
                  '<dt>Mix ID:</dt><dd>' + esc(o.mixId || "—") + '</dd>' +
                  (o.sourceFile ? '<dt>Source:</dt><dd>' + esc(o.sourceFile) + (o.tabName ? " (" + esc(o.tabName) + ")" : "") + '</dd>' : "") +
                  '</dl>';
              }

              return (
                '<div class="' + itemClasses.join(" ") + '">' +
                '<div class="order-summary-line">' +
                '<div class="order-main-text" data-action="toggle-expand" data-order-id="' + esc(o.id) + '" title="Click to expand details">' +
                '<strong>' + esc(o.contractor || "—") + '</strong>' +
                (o.yards ? " " + esc(o.yards) : "") +
                (o.concreteClass ? " " + esc(o.concreteClass) : "") +
                (o.releaseTime ? " " + esc(o.releaseTime) : "") +
                (badges.length ? '<span class="order-badges">' + badges.join("") + '</span>' : "") +
                '</div>' +
                '<div class="order-actions">' +
                '<button type="button" class="btn btn-xs" data-action="toggle-expand" data-order-id="' + esc(o.id) + '">' + (isExpanded ? "Less" : "Details") + '</button>' +
                (!item.isClassHidden
                  ? '<button type="button" class="btn btn-xs" data-action="toggle-hide-order" data-plant-id="' + esc(plant.id) + '" data-order-id="' + esc(o.id) + '">' + (item.isUserHidden ? "Show" : "Hide") + '</button>'
                  : "") +
                (o.isManual
                  ? '<button type="button" class="btn btn-xs btn-danger" data-action="delete-manual-order" data-plant-id="' + esc(plant.id) + '" data-order-id="' + esc(o.id) + '">&times;</button>'
                  : "") +
                '</div>' +
                '</div>' +
                detailHtml +
                '</div>'
              );
            }).join("") + '</div>';
          }

          var footerParts = [];
          footerParts.push('<button type="button" class="btn btn-xs btn-secondary" data-action="open-manual-order" data-plant-id="' + esc(plant.id) + '">+ Add order</button>');
          if (hiddenCount > 0) {
            footerParts.push(
              '<button type="button" class="btn-link" data-action="toggle-show-hidden" data-plant-id="' + esc(plant.id) + '">' +
              (showHidden ? "Hide excluded (" + hiddenCount + ")" : "Show " + hiddenCount + " hidden") +
              '</button>'
            );
          }
          ordersHtml += '<div class="orders-footer">' + footerParts.join("") + '</div>';

          if (openManualFormPlantId === plant.id) {
            ordersHtml +=
              '<form class="manual-order-form" data-plant-id="' + esc(plant.id) + '">' +
              '<input type="text" name="contractor" placeholder="Contractor *" required>' +
              '<input type="text" name="yards" placeholder="Yards (e.g. 10+, 1 truck)">' +
              '<input type="text" name="concreteClass" placeholder="Class (e.g. A, B, A Patch)">' +
              '<input type="text" name="releaseTime" placeholder="Release Time (e.g. 9am)">' +
              '<input type="text" name="location" class="full-span" placeholder="Delivery Location and Use">' +
              '<input type="text" name="contractPermit" placeholder="Contract # / Permit">' +
              '<input type="text" name="mixId" placeholder="Mix ID">' +
              '<div class="manual-order-form-actions">' +
              '<button type="button" class="btn btn-xs" data-action="cancel-manual-order">Cancel</button>' +
              '<button type="submit" class="btn btn-xs btn-primary">Add Order</button>' +
              '</div>' +
              '</form>';
          }
        }

        // Personnel cell HTML
        var techChipsHtml = (row.techIds || []).map(function (tid) {
          var t = allTechMap[tid];
          var name = t ? t.name : tid;
          var isConflict = !row.noStateWork && !!conflicts.techConflicts[tid];
          return (
            '<span class="tech-chip' + (isConflict ? " conflict" : "") + '">' +
            esc(name) +
            '<button type="button" data-action="remove-tech" data-plant-id="' + esc(plant.id) + '" data-tech-id="' + esc(tid) + '" aria-label="Remove">&times;</button>' +
            '</span>'
          );
        }).join("");

        var availableTechOpts = activeTechs
          .filter(function (t) { return row.techIds.indexOf(t.id) === -1; })
          .map(function (t) {
            return '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>';
          }).join("");

        var techSelectHtml = activeTechs.length === 0
          ? '<div class="no-orders-muted no-print" style="font-size:12px;">Add techs in Settings &amp; Roster</div>'
          : '<select class="cell-select" data-action="add-tech" data-plant-id="' + esc(plant.id) + '"' + (row.noStateWork ? " disabled" : "") + '>' +
            '<option value="">+ Assign tech...</option>' +
            availableTechOpts +
            '</select>';

        // Vehicle cell HTML
        var vehConflict = !row.noStateWork && row.vehicleId && !!conflicts.vehicleConflicts[row.vehicleId];
        var vehOpts = ['<option value="">— Vehicle —</option>'];
        var selectedVehInList = false;
        activeVehicles.forEach(function (v) {
          if (v.id === row.vehicleId) selectedVehInList = true;
          vehOpts.push('<option value="' + esc(v.id) + '"' + (v.id === row.vehicleId ? " selected" : "") + '>' + esc(v.label) + (v.notes ? " (" + esc(v.notes) + ")" : "") + '</option>');
        });
        if (row.vehicleId && !selectedVehInList) {
          var vObj = allVehMap[row.vehicleId];
          vehOpts.push('<option value="' + esc(row.vehicleId) + '" selected>' + esc(vObj ? vObj.label : row.vehicleId) + '</option>');
        }
        var printVehLabel = row.vehicleId ? (allVehMap[row.vehicleId] ? allVehMap[row.vehicleId].label : row.vehicleId) : "";

        return (
          '<tr class="' + (row.noStateWork ? "no-work-row" : "") + '">' +
          '<td class="col-plant">' +
          '<div class="plant-name">' + esc(plant.name) + '</div>' +
          (plant.phone ? '<div class="plant-phone">' + esc(plant.phone) + '</div>' : "") +
          '<label class="no-work-toggle">' +
          '<input type="checkbox" data-action="toggle-no-work" data-plant-id="' + esc(plant.id) + '"' + (row.noStateWork ? " checked" : "") + '> No state work' +
          '</label>' +
          '</td>' +
          '<td class="col-leave">' +
          '<input type="text" class="leave-input" placeholder="e.g. 7:30 AM" value="' + esc(row.leaveTime || "") + '" data-action="edit-leave" data-plant-id="' + esc(plant.id) + '"' + (row.noStateWork ? " disabled" : "") + '>' +
          '<div class="print-only">' + esc(row.noStateWork ? "" : (row.leaveTime || "")) + '</div>' +
          '</td>' +
          '<td class="col-orders">' + ordersHtml + '</td>' +
          '<td class="col-personnel">' +
          '<div class="tech-chips">' + techChipsHtml + '</div>' +
          techSelectHtml +
          '</td>' +
          '<td class="col-vehicle">' +
          '<select class="cell-select' + (vehConflict ? " conflict" : "") + '" data-action="select-vehicle" data-plant-id="' + esc(plant.id) + '"' + (row.noStateWork ? " disabled" : "") + '>' +
          vehOpts.join("") +
          '</select>' +
          (vehConflict ? '<div class="conflict-hint">Double-booked</div>' : "") +
          '<div class="print-only">' + esc(row.noStateWork ? "" : printVehLabel) + '</div>' +
          '</td>' +
          '</tr>'
        );
      });
      tbody.innerHTML = rowsHtml.join("");
    }

    // Comments & Notes
    var commentsEl = document.getElementById("day-comments-input");
    if (commentsEl && document.activeElement !== commentsEl) commentsEl.value = day.comments || "";
    var printComments = document.getElementById("print-comments-box");
    if (printComments) printComments.textContent = day.comments || "";

    var notesList = document.getElementById("dmf-notes-list");
    if (notesList) {
      if (!day.notes || day.notes.length === 0) {
        notesList.innerHTML = '<div class="no-orders-muted">No DMF-16 form notes for this date.</div>';
      } else {
        notesList.innerHTML = day.notes.map(function (n) {
          var label = (n.facility ? n.facility + " — " : "") + n.tabName;
          return '<div class="note-item"><div class="note-source">' + esc(label) + '</div><div>' + esc(n.text) + '</div></div>';
        }).join("");
      }
    }
  }

  // =========================================================
  // SETTINGS & ROSTER VIEW RENDERING
  // =========================================================
  function renderSettingsView() {
    // 1. Plants table
    var plantsBody = document.getElementById("settings-plants-tbody");
    if (plantsBody) {
      plantsBody.innerHTML = state.plants.map(function (p, idx) {
        return (
          '<tr>' +
          '<td style="width:74px;white-space:nowrap;">' +
          '<button type="button" class="btn btn-xs" data-settings="move-plant" data-id="' + esc(p.id) + '" data-dir="-1"' + (idx === 0 ? " disabled" : "") + '>&uarr;</button> ' +
          '<button type="button" class="btn btn-xs" data-settings="move-plant" data-id="' + esc(p.id) + '" data-dir="1"' + (idx === state.plants.length - 1 ? " disabled" : "") + '>&darr;</button>' +
          '</td>' +
          '<td><input type="text" value="' + esc(p.name) + '" data-settings="edit-plant" data-id="' + esc(p.id) + '" data-field="name"></td>' +
          '<td><input type="text" value="' + esc(p.producer || "") + '" data-settings="edit-plant" data-id="' + esc(p.id) + '" data-field="producer"></td>' +
          '<td><input type="text" value="' + esc(p.phone || "") + '" placeholder="(302) 555-0100" data-settings="edit-plant" data-id="' + esc(p.id) + '" data-field="phone"></td>' +
          '<td style="width:70px;"><button type="button" class="btn btn-xs btn-danger" data-settings="delete-plant" data-id="' + esc(p.id) + '">Delete</button></td>' +
          '</tr>'
        );
      }).join("");
    }

    // 2. Tab Mappings table
    var mapBody = document.getElementById("settings-mappings-tbody");
    var plantOptionsHtml = function (selectedId) {
      return state.plants.map(function (p) {
        return '<option value="' + esc(p.id) + '"' + (p.id === selectedId ? " selected" : "") + '>' + esc(p.name) + '</option>';
      }).join("");
    };
    if (mapBody) {
      mapBody.innerHTML = state.tabMappings.map(function (m) {
        return (
          '<tr>' +
          '<td><input type="text" value="' + esc(m.facility) + '" data-settings="edit-mapping" data-id="' + esc(m.id) + '" data-field="facility"></td>' +
          '<td><input type="text" value="' + esc(m.tabName) + '" data-settings="edit-mapping" data-id="' + esc(m.id) + '" data-field="tabName"></td>' +
          '<td><select data-settings="edit-mapping" data-id="' + esc(m.id) + '" data-field="plantId">' + plantOptionsHtml(m.plantId) + '</select></td>' +
          '<td style="width:70px;"><button type="button" class="btn btn-xs btn-danger" data-settings="delete-mapping" data-id="' + esc(m.id) + '">Delete</button></td>' +
          '</tr>'
        );
      }).join("");
    }
    var newMapPlantSelect = document.getElementById("new-mapping-plant");
    if (newMapPlantSelect) {
      newMapPlantSelect.innerHTML = plantOptionsHtml(state.plants[0] ? state.plants[0].id : "");
    }

    // 3. Vehicles table
    var vehBody = document.getElementById("settings-vehicles-tbody");
    if (vehBody) {
      if (state.roster.vehicles.length === 0) {
        vehBody.innerHTML = '<tr><td colspan="4" class="no-orders-muted">No vehicles yet. Add one below or bulk paste.</td></tr>';
      } else {
        vehBody.innerHTML = state.roster.vehicles.map(function (v) {
          return (
            '<tr>' +
            '<td><input type="text" value="' + esc(v.label) + '" data-settings="edit-vehicle" data-id="' + esc(v.id) + '" data-field="label"></td>' +
            '<td><input type="text" value="' + esc(v.notes || "") + '" placeholder="Notes" data-settings="edit-vehicle" data-id="' + esc(v.id) + '" data-field="notes"></td>' +
            '<td style="width:66px;text-align:center;"><input type="checkbox"' + (v.active !== false ? " checked" : "") + ' data-settings="edit-vehicle-active" data-id="' + esc(v.id) + '"></td>' +
            '<td style="width:70px;"><button type="button" class="btn btn-xs btn-danger" data-settings="delete-vehicle" data-id="' + esc(v.id) + '">Delete</button></td>' +
            '</tr>'
          );
        }).join("");
      }
    }

    // 4. Techs table
    var vehOptionsHtml = function (selectedId) {
      var opts = ['<option value="">(None)</option>'];
      state.roster.vehicles.forEach(function (v) {
        opts.push('<option value="' + esc(v.id) + '"' + (v.id === selectedId ? " selected" : "") + '>' + esc(v.label) + '</option>');
      });
      return opts.join("");
    };
    var techBody = document.getElementById("settings-techs-tbody");
    if (techBody) {
      if (state.roster.techs.length === 0) {
        techBody.innerHTML = '<tr><td colspan="6" class="no-orders-muted">No technicians yet. Add one below or bulk paste.</td></tr>';
      } else {
        techBody.innerHTML = state.roster.techs.map(function (t) {
          return (
            '<tr>' +
            '<td><input type="text" value="' + esc(t.name) + '" data-settings="edit-tech" data-id="' + esc(t.id) + '" data-field="name"></td>' +
            '<td><select data-settings="edit-tech" data-id="' + esc(t.id) + '" data-field="defaultVehicleId">' + vehOptionsHtml(t.defaultVehicleId) + '</select></td>' +
            '<td><input type="email" value="' + esc(t.email || "") + '" placeholder="name@example.com" data-settings="edit-tech" data-id="' + esc(t.id) + '" data-field="email"></td>' +
            '<td><input type="text" value="' + esc(t.phone || "") + '" placeholder="(302) 555-0100" data-settings="edit-tech" data-id="' + esc(t.id) + '" data-field="phone"></td>' +
            '<td style="width:66px;text-align:center;"><input type="checkbox"' + (t.active !== false ? " checked" : "") + ' data-settings="edit-tech-active" data-id="' + esc(t.id) + '"></td>' +
            '<td style="width:70px;"><button type="button" class="btn btn-xs btn-danger" data-settings="delete-tech" data-id="' + esc(t.id) + '">Delete</button></td>' +
            '</tr>'
          );
        }).join("");
      }
    }
    var newTechVeh = document.getElementById("new-tech-vehicle");
    if (newTechVeh) newTechVeh.innerHTML = vehOptionsHtml("");

    // 4b. Distribution emails
    var distEl = document.getElementById("distribution-emails-text");
    if (distEl && document.activeElement !== distEl) {
      distEl.value = ((state.notifications && state.notifications.distributionEmails) || []).join("\n");
    }

    // 5. Concrete Class Rules
    var classBody = document.getElementById("settings-classes-tbody");
    if (classBody) {
      var keys = Object.keys(state.classRules).sort();
      if (keys.length === 0) {
        classBody.innerHTML = '<tr><td colspan="3" class="no-orders-muted">Classes appear here automatically when you import DMF-16 forms (or add one below).</td></tr>';
      } else {
        classBody.innerHTML = keys.map(function (cls) {
          var rule = state.classRules[cls] || "show";
          return (
            '<tr>' +
            '<td><strong>' + esc(cls) + '</strong></td>' +
            '<td>' +
            '<select data-settings="edit-class-rule" data-class="' + esc(cls) + '">' +
            '<option value="show"' + (rule === "show" ? " selected" : "") + '>Show normally</option>' +
            '<option value="flag"' + (rule === "flag" ? " selected" : "") + '>Flag (highlight)</option>' +
            '<option value="hide"' + (rule === "hide" ? " selected" : "") + '>Hide from schedule</option>' +
            '</select>' +
            '</td>' +
            '<td style="width:70px;"><button type="button" class="btn btn-xs btn-danger" data-settings="delete-class-rule" data-class="' + esc(cls) + '">Remove</button></td>' +
            '</tr>'
          );
        }).join("");
      }
    }

    renderEmailSettingsFields();
    renderLogs();
  }

  function renderEmailSettingsFields() {
    var n = Store.normalizeNotificationSettings(state.notifications);
    state.notifications = n;
    var set = function (id, val, prop) {
      var el = document.getElementById(id);
      if (!el || document.activeElement === el) return;
      if (prop === "checked") el.checked = val; else el.value = val;
    };
    set("distribution-emails-text", (n.distributionEmails || []).join("\n"));
    set("source-mailbox-note", n.sourceMailboxNote || "");
    set("allowed-forwarders-text", (n.allowedForwarders || []).join("\n"));
    set("dispatch-enabled", !!n.dispatchEnabled, "checked");
    set("dispatch-time", n.dispatchTime || "17:00");
    set("dispatch-timezone", n.dispatchTimezone || "America/New_York");
    set("dispatch-recipient-mode", n.recipientMode === "assigned" ? "assigned" : "all");
    set("dispatch-email-enabled", n.emailEnabled !== false, "checked");
    set("dispatch-sms-enabled", !!n.smsEnabled, "checked");
    var dd = document.getElementById("dispatch-now-date");
    if (dd && !dd.value) dd.value = nextWeekdayIso(todayInZone(n.dispatchTimezone || "America/New_York"));
  }

  function todayInZone(tz) {
    try {
      var p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map(function (x) { return [x.type, x.value]; }));
      return p.year + "-" + p.month + "-" + p.day;
    } catch (_) { return Store.todayIso(); }
  }

  function nextWeekdayIso(iso) {
    var parts = iso.split("-");
    var d = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
    do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
    return d.toISOString().slice(0, 10);
  }

  function fmtWhen(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d.getTime()) ? esc(iso) : esc(d.toLocaleString());
  }

  function statusBadge(st) {
    var k = String(st || "ok").toLowerCase();
    var cls = k === "ok" ? "badge-ok" : (k === "error" ? "badge-err" : "badge-warn");
    return '<span class="badge ' + cls + '">' + esc(k) + '</span>';
  }

  function renderLogs() {
    var histBody = document.getElementById("settings-history-tbody");
    var dispBody = document.getElementById("settings-dispatch-tbody");
    if (!histBody || !backend) return;
    backend.getLogs().then(function (logs) {
      var imps = logs.imports || [];
      if (!imps.length) {
        histBody.innerHTML = '<tr><td colspan="8" class="no-orders-muted">No files imported yet.</td></tr>';
      } else {
        histBody.innerHTML = imps.slice(0, 30).map(function (h) {
          var src = h.source === "email" ? "Forwarded email" : h.source === "sample" ? "Sample" : h.source === "backup" ? "Backup" : "Web upload";
          return '<tr>' +
            '<td>' + fmtWhen(h.importedAt) + '</td>' +
            '<td>' + esc(src) + '</td>' +
            '<td>' + esc(h.fileName || "") + '</td>' +
            '<td>' + esc(h.sender || "") + '</td>' +
            '<td>' + esc(h.targetDate || "") + '</td>' +
            '<td>' + esc(h.orderCount != null ? h.orderCount : "") + (h.tabsImported != null ? " (" + esc(h.tabsImported) + " tabs)" : "") + '</td>' +
            '<td>' + statusBadge(h.status) + '</td>' +
            '<td>' + esc(h.message || "") + '</td>' +
            '</tr>';
        }).join("");
      }
      if (dispBody) {
        var ds = logs.dispatches || [];
        if (!ds.length) {
          dispBody.innerHTML = '<tr><td colspan="8" class="no-orders-muted">No dispatch runs yet.</td></tr>';
        } else {
          dispBody.innerHTML = ds.slice(0, 30).map(function (d) {
            var rec = Array.isArray(d.recipients) ? d.recipients : [];
            return '<tr>' +
              '<td>' + fmtWhen(d.ranAt) + '</td>' +
              '<td>' + esc(d.trigger || "") + '</td>' +
              '<td>' + esc(d.scheduleDate || "") + '</td>' +
              '<td>' + statusBadge(d.status) + '</td>' +
              '<td>' + esc(d.emailStatus || "") + '</td>' +
              '<td>' + esc(d.smsStatus || "") + '</td>' +
              '<td title="' + esc(rec.join(", ")) + '">' + rec.length + '</td>' +
              '<td>' + esc(d.error || "") + '</td>' +
              '</tr>';
          }).join("");
        }
      }
    }).catch(function (err) {
      histBody.innerHTML = '<tr><td colspan="8" class="no-orders-muted">Could not load log: ' + esc(err.message || err) + '</td></tr>';
    });
  }

  function recordImport(entry) {
    if (!backend) return;
    Promise.resolve(backend.logImport(entry)).then(function () {
      if (backend.kind === "demo") return backend.save(state);
    }).then(function () {
      if (activeView === "settings") renderLogs();
    }).catch(function () {});
  }

  function describeDispatch(res) {
    if (!res) return "No response from the dispatch function.";
    if (res.demo) return res.error;
    var parts = [];
    if (res.scheduleDate) parts.push("Schedule date " + res.scheduleDate);
    if (res.emailStatus) parts.push("Email: " + res.emailStatus);
    if (res.smsStatus) parts.push("SMS: " + res.smsStatus);
    if (res.recipients && res.recipients.length) parts.push("Recipients: " + res.recipients.join(", "));
    if (res.errors && res.errors.length) parts.push("Errors: " + res.errors.join(" | "));
    if (res.error) parts.push("Error: " + res.error);
    if (res.skipped) parts.push("Skipped: " + res.reason);
    return (res.ok ? "Done. " : "Not sent. ") + parts.join(" • ");
  }

  // =========================================================
  // IMPORT PIPELINE & REVIEW MODAL
  // =========================================================
  function isExcelFilename(name) {
    var lower = String(name || "").toLowerCase();
    return (lower.endsWith(".xlsx") || lower.endsWith(".xls")) && !lower.startsWith("~$");
  }

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) { return isExcelFilename(f.name); });
    if (files.length === 0) {
      setBanner("warn", "No .xlsx or .xls files selected.");
      return;
    }

    var promises = files.map(function (file) {
      return file.arrayBuffer().then(function (buf) {
        var parsed = Parser.parseWorkbook(XLSX, new Uint8Array(buf), file.name);
        return { parsed: parsed, fileMeta: { lastModified: file.lastModified } };
      });
    });

    Promise.all(promises).then(function (items) {
      pendingImports = items;
      openImportModal();
    }).catch(function (err) {
      setBanner("danger", "Could not read Excel file: " + esc(err && err.message ? err.message : String(err)));
    });
  }

  function openImportModal() {
    var modal = document.getElementById("import-modal");
    var body = document.getElementById("import-modal-body");
    if (!modal || !body) return;

    var plantOpts = function () {
      var arr = state.plants.map(function (p) {
        return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>';
      });
      arr.unshift('<option value="__create__">+ Create new plant automatically</option>');
      arr.push('<option value="__skip__">(Skip this tab)</option>');
      return arr.join("");
    };

    var html = pendingImports.map(function (item, idx) {
      var wb = item.parsed;
      var defaultDate = wb.detectedDate || selectedDate || Store.todayIso();
      var dateNote = wb.dateSource === "sheet"
        ? "Detected from form date cell"
        : (wb.dateSource === "filename" ? "Detected from filename" : "No date found on form — please pick the target date");

      var unmappedRows = [];
      var mappedSummary = [];

      wb.activeTabs.forEach(function (tab) {
        var m = Store.findMapping(state, tab.facility, tab.tabName);
        if (m) {
          var p = state.plants.find(function (pl) { return pl.id === m.plantId; });
          mappedSummary.push(esc(tab.tabName) + " &rarr; " + esc(p ? p.name : m.plantId) + " (" + tab.orders.length + " orders)");
        } else {
          unmappedRows.push(
            '<tr>' +
            '<td>' + esc(tab.facility || "(blank)") + '</td>' +
            '<td><strong>' + esc(tab.tabName) + '</strong> (' + tab.orders.length + ' orders)</td>' +
            '<td>' +
            '<select class="import-map-select" data-file-idx="' + idx + '" data-tab="' + esc(tab.tabName) + '">' +
            plantOpts() +
            '</select>' +
            '</td>' +
            '</tr>'
          );
        }
      });

      return (
        '<div class="panel-card" style="margin-bottom:12px;">' +
        '<div style="font-weight:600;margin-bottom:6px;">' + esc(wb.fileName) + ' &mdash; ' + wb.totalOrders + ' orders across ' + wb.activeTabs.length + ' active tab(s)</div>' +
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:8px;">' +
        '<label><strong>Target Schedule Date:</strong> <input type="date" class="import-date-input" data-file-idx="' + idx + '" value="' + esc(defaultDate) + '"></label>' +
        '<span style="font-size:12.5px;color:var(--text-muted);">' + esc(dateNote) + '</span>' +
        '</div>' +
        (mappedSummary.length ? '<div style="font-size:13px;margin-bottom:6px;"><strong>Mapped tabs:</strong> ' + mappedSummary.join("; ") + '</div>' : "") +
        (wb.emptyTabs.length ? '<div style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px;">Empty tabs skipped: ' + esc(wb.emptyTabs.map(function (t) { return t.tabName; }).join(", ")) + '</div>' : "") +
        (unmappedRows.length
          ? '<div style="margin-top:8px;"><strong>Unmapped tabs (choice will be remembered):</strong>' +
            '<table class="data-table"><thead><tr><th>Facility</th><th>Tab</th><th>Map to Plant</th></tr></thead><tbody>' +
            unmappedRows.join("") +
            '</tbody></table></div>'
          : "") +
        '</div>'
      );
    }).join("");

    body.innerHTML = html;
    modal.classList.add("open");
  }

  function closeImportModal() {
    var modal = document.getElementById("import-modal");
    if (modal) modal.classList.remove("open");
    pendingImports = [];
  }

  function confirmImportModal() {
    var summaries = [];
    var lastDate = selectedDate;

    pendingImports.forEach(function (item, idx) {
      var dateInput = document.querySelector('.import-date-input[data-file-idx="' + idx + '"]');
      var targetDate = (dateInput && dateInput.value) ? dateInput.value : (item.parsed.detectedDate || selectedDate || Store.todayIso());
      lastDate = targetDate;

      var tabToPlantId = {};
      item.parsed.activeTabs.forEach(function (tab) {
        var existing = Store.findMapping(state, tab.facility, tab.tabName);
        if (existing) {
          tabToPlantId[tab.tabName] = existing.plantId;
        } else {
          var sel = document.querySelector('.import-map-select[data-file-idx="' + idx + '"][data-tab="' + CSS.escape(tab.tabName) + '"]');
          var val = sel ? sel.value : "__create__";
          if (val === "__skip__") {
            tabToPlantId[tab.tabName] = null;
          } else if (val === "__create__") {
            var newName = tab.facility ? (tab.facility.replace(/\s+concrete$/i, "") + " - " + tab.tabName) : tab.tabName;
            var created = Store.addPlant(state, newName, tab.facility, "");
            Store.setTabMapping(state, tab.facility, tab.tabName, created.id);
            tabToPlantId[tab.tabName] = created.id;
          } else {
            Store.setTabMapping(state, tab.facility, tab.tabName, val);
            tabToPlantId[tab.tabName] = val;
          }
        }
      });

      var res = Store.applyParsedWorkbook(state, item.parsed, targetDate, tabToPlantId, item.fileMeta);
      recordImport({ source: "web", fileName: res.fileName, targetDate: res.targetDate, orderCount: res.ordersImported, tabsImported: res.tabsImported,
        message: "Uploaded in the web app" + (res.replacedSources ? " (updated existing)" : "") });
      summaries.push(
        "<strong>" + esc(res.fileName) + "</strong> &rarr; " + esc(res.targetDate) +
        ": " + res.ordersImported + " orders across " + res.tabsImported + " tab(s)" +
        (res.emptyTabCount ? " (" + res.emptyTabCount + " empty skipped)" : "") +
        (res.replacedSources ? " [updated existing]" : "")
      );
    });

    selectedDate = lastDate;
    persist();
    closeImportModal();
    renderScheduleView();
    setBanner("info", "<strong>Import complete:</strong> " + summaries.join(" | "));
  }

  async function loadSampleWorkbook() {
    var buf;
    try {
      var resp = await fetch("./sample/sample-DMF-16-heritage.xlsx");
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      buf = await resp.arrayBuffer();
    } catch (e) {
      setBanner("danger", "Could not load the sample workbook: " + esc(e && e.message ? e.message : String(e)));
      return;
    }
    try {
      var parsed = Parser.parseWorkbook(XLSX, new Uint8Array(buf), "sample-DMF-16-heritage.xlsx");
      var targetDate = parsed.detectedDate || selectedDate || Store.todayIso();
      var tabToPlantId = {};
      parsed.activeTabs.forEach(function (tab) {
        var m = Store.findMapping(state, tab.facility, tab.tabName);
        if (m) {
          tabToPlantId[tab.tabName] = m.plantId;
        } else {
          var newName = (tab.facility ? tab.facility.replace(/\s+concrete$/i, "") + " - " : "") + tab.tabName;
          var created = Store.addPlant(state, newName, tab.facility, "");
          Store.setTabMapping(state, tab.facility, tab.tabName, created.id);
          tabToPlantId[tab.tabName] = created.id;
        }
      });
      var res = Store.applyParsedWorkbook(state, parsed, targetDate, tabToPlantId, { lastModified: 0 });
      recordImport({ source: "sample", fileName: "sample-DMF-16-heritage.xlsx", targetDate: res.targetDate, orderCount: res.ordersImported, tabsImported: res.tabsImported,
        message: "Loaded sample DMF-16 (" + res.emptyTabCount + " empty tabs skipped)" });
      selectedDate = targetDate;
      persist();
      renderScheduleView();
      setBanner(
        "info",
        "<strong>Loaded sample DMF-16:</strong> " + res.ordersImported + " orders across " + res.tabsImported +
        " active tabs for <strong>" + esc(res.targetDate) + "</strong> (" + res.emptyTabCount + " empty tabs skipped)."
      );
    } catch (err) {
      setBanner("danger", "Sample load failed: " + esc(err && err.message ? err.message : String(err)));
    }
  }

  // =========================================================
  // FILE SYSTEM ACCESS API — INTAKE FOLDER SYNC
  // =========================================================
  async function syncIntakeFolder(forcePick) {
    if (!supportsFolderSync()) {
      setBanner("warn", "Folder sync requires Edge or Chrome on desktop. Use Drag & Drop or Pick Excel Files instead.");
      return;
    }
    try {
      var handle = forcePick ? null : await Store.loadDirectoryHandle();
      if (!handle) {
        handle = await window.showDirectoryPicker({ mode: "read" });
        await Store.saveDirectoryHandle(handle);
      }

      if (typeof handle.queryPermission === "function") {
        var perm = await handle.queryPermission({ mode: "read" });
        if (perm !== "granted") {
          perm = await handle.requestPermission({ mode: "read" });
          if (perm !== "granted") {
            setBanner("warn", "Folder read permission was not granted.");
            return;
          }
        }
      }

      intakeFolderName = handle.name || "";
      intakeFolderHandle = handle;
      updateFolderSyncButtons();

      var newFiles = [];
      for await (var entry of handle.values()) {
        if (entry.kind !== "file") continue;
        if (!isExcelFilename(entry.name)) continue;
        var file = await entry.getFile();
        if (!Store.isFileAlreadyImported(state, file.name, file.lastModified)) {
          newFiles.push(file);
        }
      }

      if (newFiles.length === 0) {
        setBanner("info", 'Folder <strong>' + esc(intakeFolderName) + '</strong> scanned — no new or updated Excel files found.');
        return;
      }

      handleFiles(newFiles);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      setBanner("danger", "Folder sync error: " + esc(err && err.message ? err.message : String(err)));
    }
  }


  // =========================================================
  // NOTIFY / EMAIL STAFF MODAL
  // =========================================================
  var notifyMode = "all";
  var notifyStatusTimer = null;

  function notifyStatus(msg, isError) {
    var el = document.getElementById("notify-status");
    if (!el) return;
    el.textContent = msg || "";
    el.style.color = isError ? "var(--danger-text)" : "var(--accent)";
    clearTimeout(notifyStatusTimer);
    if (msg) notifyStatusTimer = setTimeout(function () { el.textContent = ""; }, 6000);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error("Copy failed"));
    });
  }

  function currentNotifyData() {
    var snap = Notify.buildDaySnapshot(state, selectedDate);
    var techs = Notify.buildTechNotifications(state, snap);
    var recipients = Notify.buildRecipients(state, techs, notifyMode);
    var subject = Notify.buildSubject(snap);
    var body = Notify.buildScheduleText(snap);
    var validEmails = recipients.filter(function (r) { return r.valid; }).map(function (r) { return r.email; });
    var mailto = Notify.buildMailto(validEmails, subject, body);
    return { snap: snap, techs: techs, recipients: recipients, subject: subject, body: body, validEmails: validEmails, mailto: mailto };
  }

  function renderNotifyModal() {
    var d = currentNotifyData();
    var body = document.getElementById("notify-modal-body");

    var recipsHtml = d.recipients.length === 0
      ? '<div class="no-orders-muted">No recipients yet. Add technician emails or Distribution / Extra Emails in Settings &amp; Roster.</div>'
      : '<div class="recipient-list">' + d.recipients.map(function (r) {
          return '<span class="recipient-chip' + (r.kind === "distribution" ? " distribution" : "") + (r.valid ? "" : " invalid") + '">' +
            '<span class="who">' + esc(r.label) + '</span> ' + esc(r.email) + (r.valid ? "" : " &#9888;") + '</span>';
        }).join("") + '</div>';

    var missing = [];
    if (notifyMode === "all") {
      state.roster.techs.forEach(function (t) { if (t.active !== false && !(t.email || "").trim()) missing.push(t.name); });
    } else {
      d.techs.forEach(function (t) { if (!(t.email || "").trim()) missing.push(t.name); });
    }

    var smsHtml = d.techs.length === 0
      ? '<div class="no-orders-muted">No technicians assigned on this date.</div>'
      : '<div class="tech-sms-grid">' + d.techs.map(function (t, i) {
          var meta = [];
          if (t.phone) meta.push("State phone: " + t.phone);
          if (t.email) meta.push(t.email);
          meta.push(t.smsText.length + " characters");
          return '<div class="tech-sms-card">' +
            '<div class="tech-sms-head"><span class="tech-sms-name">' + esc(t.name) + '</span>' +
            '<button type="button" class="btn btn-xs btn-secondary" data-notify-copy-tech="' + i + '">Copy</button></div>' +
            '<div class="tech-sms-meta">' + esc(meta.join(" \u2022 ")) + '</div>' +
            '<pre class="tech-sms-text" data-tech-index="' + i + '">' + esc(t.smsText) + '</pre>' +
            '</div>';
        }).join("") + '</div>';

    body.innerHTML =
      '<div class="notify-section">' +
      '<h3>Recipients</h3>' +
      '<div class="notify-mode">' +
      '<label><input type="radio" name="notify-mode" value="all"' + (notifyMode === "all" ? " checked" : "") + '> All active staff</label>' +
      '<label><input type="radio" name="notify-mode" value="assigned"' + (notifyMode === "assigned" ? " checked" : "") + '> Only assigned techs</label>' +
      '<span style="color:var(--text-muted);font-size:12.5px;">Distribution emails are always included.</span>' +
      '</div>' +
      recipsHtml +
      (missing.length ? '<div class="notify-note">No email on file for: ' + esc(missing.join(", ")) + '. Add emails in Settings &amp; Roster.</div>' : "") +
      '</div>' +
      '<div class="notify-section">' +
      '<h3>Schedule Message</h3>' +
      '<div class="notify-field-label">Subject</div>' +
      '<input type="text" class="notify-subject" id="notify-subject" readonly value="' + esc(d.subject) + '">' +
      '<div class="notify-field-label">Plain-text preview for ' + esc(d.snap.formattedDate) + '</div>' +
      '<textarea class="notify-preview" id="notify-preview" readonly>' + esc(d.body) + '</textarea>' +
      (d.mailto.tooLong ? '<div class="notify-note" id="notify-long-note">This message is long (' + d.mailto.length.toLocaleString() + ' characters in the link), and Outlook may cut off part of it when opened from a link. Click <strong>Copy Email Text</strong> and paste it into the Outlook message instead.</div>' : "") +
      '</div>' +
      '<div class="notify-section">' +
      '<h3>Per-Tech Texts</h3>' +
      smsHtml +
      '</div>' +
      '<div class="notify-section" style="font-size:12.5px;color:var(--text-muted);">' +
      'For the 5:00 PM auto-send, export <code>' + esc(Notify.dispatchFileName(selectedDate)) + '</code>. See Help / Setup for the Power Automate flow.' +
      '</div>';

    var outlook = document.getElementById("btn-notify-outlook");
    outlook.setAttribute("href", d.mailto.url);
    outlook.dataset.tooLong = d.mailto.tooLong ? "1" : "0";

  }

  function openNotifyModal() {
    notifyMode = (state.notifications && state.notifications.recipientMode) || "all";
    renderNotifyModal();
    document.getElementById("notify-modal").classList.add("open");
  }

  function closeNotifyModal() {
    document.getElementById("notify-modal").classList.remove("open");
  }

  function dispatchJsonText() {
    return JSON.stringify(Notify.buildDispatch(state, selectedDate, notifyMode), null, 2);
  }

  async function saveDispatchToFolder() {
    if (!intakeFolderHandle) {
      notifyStatus("No intake folder connected. Use Export instead.", true);
      return;
    }
    try {
      var opts = { mode: "readwrite" };
      var perm = typeof intakeFolderHandle.queryPermission === "function" ? await intakeFolderHandle.queryPermission(opts) : "granted";
      if (perm !== "granted" && typeof intakeFolderHandle.requestPermission === "function") {
        perm = await intakeFolderHandle.requestPermission(opts);
      }
      if (perm !== "granted") {
        notifyStatus("Permission to save into the folder was not granted. Use Export instead.", true);
        return;
      }
      var name = Notify.dispatchFileName(selectedDate);
      var fh = await intakeFolderHandle.getFileHandle(name, { create: true });
      var w = await fh.createWritable();
      await w.write(dispatchJsonText());
      await w.close();
      notifyStatus("Saved " + name + " to " + (intakeFolderHandle.name || "folder") + ".");
    } catch (err) {
      notifyStatus("Could not save to folder: " + (err && err.message ? err.message : String(err)), true);
    }
  }

  // =========================================================
  // DOWNLOADS (CSV & JSON BACKUP)
  // =========================================================
  function triggerDownload(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  // =========================================================
  // EVENT BINDINGS
  // =========================================================
  function bindEvents() {
    // Top nav
    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        switchView(btn.getAttribute("data-view"));
      });
    });

    // Date bar
    document.getElementById("btn-prev-day").addEventListener("click", function () {
      selectedDate = shiftDate(selectedDate, -1);
      persist();
      renderScheduleView();
    });
    document.getElementById("btn-next-day").addEventListener("click", function () {
      selectedDate = shiftDate(selectedDate, 1);
      persist();
      renderScheduleView();
    });
    document.getElementById("btn-today").addEventListener("click", function () {
      selectedDate = Store.todayIso();
      persist();
      renderScheduleView();
    });
    document.getElementById("schedule-date-input").addEventListener("change", function (e) {
      if (e.target.value) {
        selectedDate = e.target.value;
        persist();
        renderScheduleView();
      }
    });
    document.getElementById("dates-with-data-select").addEventListener("change", function (e) {
      if (e.target.value) {
        selectedDate = e.target.value;
        persist();
        renderScheduleView();
      }
    });

    // File input & drag-drop
    var fileInput = document.getElementById("excel-file-input");
    document.getElementById("btn-pick-files").addEventListener("click", function () {
      fileInput.value = "";
      fileInput.click();
    });
    fileInput.addEventListener("change", function (e) {
      if (e.target.files && e.target.files.length) handleFiles(e.target.files);
    });

    var dropzone = document.getElementById("excel-dropzone");
    ["dragenter", "dragover"].forEach(function (evt) {
      dropzone.addEventListener(evt, function (e) {
        e.preventDefault();
        dropzone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach(function (evt) {
      dropzone.addEventListener(evt, function (e) {
        e.preventDefault();
        dropzone.classList.remove("dragover");
      });
    });
    dropzone.addEventListener("drop", function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });

    // Folder sync, sample, print, CSV
    document.getElementById("btn-load-sample").addEventListener("click", loadSampleWorkbook);
    document.getElementById("btn-print-sheet").addEventListener("click", function () { window.print(); });
    document.getElementById("btn-export-csv").addEventListener("click", function () {
      var csv = Store.exportDayCsv(state, selectedDate);
      triggerDownload("concrete-schedule-" + selectedDate + ".csv", csv, "text/csv;charset=utf-8");
    });

    // Import modal buttons
    document.getElementById("btn-import-cancel").addEventListener("click", closeImportModal);
    document.getElementById("btn-import-confirm").addEventListener("click", confirmImportModal);


    // Notify / Email Staff
    document.getElementById("btn-notify-staff").addEventListener("click", openNotifyModal);
    document.getElementById("btn-notify-close").addEventListener("click", closeNotifyModal);
    document.getElementById("btn-notify-done").addEventListener("click", closeNotifyModal);
    document.getElementById("notify-modal").addEventListener("click", function (e) {
      if (e.target === this) closeNotifyModal();
    });
    document.getElementById("notify-modal-body").addEventListener("change", function (e) {
      if (e.target && e.target.name === "notify-mode") {
        notifyMode = e.target.value === "assigned" ? "assigned" : "all";
        if (!state.notifications) state.notifications = { distributionEmails: [], recipientMode: "all" };
        state.notifications.recipientMode = notifyMode;
        persist();
        renderNotifyModal();
      }
    });
    document.getElementById("notify-modal-body").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-notify-copy-tech]");
      if (!btn) return;
      var idx = parseInt(btn.getAttribute("data-notify-copy-tech"), 10);
      var t = currentNotifyData().techs[idx];
      if (!t) return;
      copyText(t.smsText).then(function () { notifyStatus("Copied text for " + t.name + "."); })
        .catch(function () { notifyStatus("Copy failed. Select the text and press Ctrl+C.", true); });
    });
    document.getElementById("btn-notify-copy").addEventListener("click", function () {
      var d = currentNotifyData();
      copyText("Subject: " + d.subject + "\n\n" + d.body).then(function () { notifyStatus("Email text copied to clipboard."); })
        .catch(function () { notifyStatus("Copy failed. Select the preview text and press Ctrl+C.", true); });
    });
    document.getElementById("btn-notify-outlook").addEventListener("click", function () {
      var d = currentNotifyData();
      if (d.mailto.tooLong) {
        copyText(d.body).then(function () { notifyStatus("Long message: body copied to clipboard. Paste it into the Outlook draft if it was cut off."); });
      }
    });
    document.getElementById("btn-notify-send-now").addEventListener("click", function () {
      var btn = document.getElementById("btn-notify-send-now");
      if (backend.kind === "demo") {
        notifyStatus("Demo mode: nothing is sent. Use Open in Outlook, or connect Supabase to send for real.", true);
        return;
      }
      if (!confirm("Send the schedule for " + formatDisplayDate(selectedDate) + " now to the listed recipients?")) return;
      btn.disabled = true;
      notifyStatus("Sending…");
      backend.dispatch({ date: selectedDate, force: true, mode: notifyMode }).then(function (res) {
        btn.disabled = false;
        notifyStatus(describeDispatch(res), !(res && res.ok));
      }).catch(function (err) {
        btn.disabled = false;
        notifyStatus("Send failed: " + (err && err.message ? err.message : String(err)), true);
      });
    });
    document.getElementById("btn-notify-copy-texts").addEventListener("click", function () {
      var d = currentNotifyData();
      if (!d.techs.length) { notifyStatus("No technicians assigned on this date.", true); return; }
      var all = d.techs.map(function (t) { return t.name + (t.phone ? " (" + t.phone + ")" : "") + ":\n" + t.smsText; }).join("\n\n----\n\n");
      copyText(all).then(function () { notifyStatus("Copied " + d.techs.length + " per-tech text(s)."); })
        .catch(function () { notifyStatus("Copy failed.", true); });
    });

    // Comments
    document.getElementById("day-comments-input").addEventListener("input", function (e) {
      var day = Store.ensureDay(state, selectedDate);
      day.comments = e.target.value;
      var printComments = document.getElementById("print-comments-box");
      if (printComments) printComments.textContent = day.comments;
      persist();
    });

    // Delegated Schedule Table Events
    var tbody = document.getElementById("schedule-tbody");
    tbody.addEventListener("click", function (e) {
      var target = e.target.closest("[data-action]");
      if (!target) return;
      var action = target.getAttribute("data-action");
      var plantId = target.getAttribute("data-plant-id");
      var orderId = target.getAttribute("data-order-id");

      if (action === "toggle-expand" && orderId) {
        expandedOrderIds[orderId] = !expandedOrderIds[orderId];
        renderScheduleView();
      } else if (action === "toggle-hide-order" && plantId && orderId) {
        var row = Store.ensurePlantRow(state, selectedDate, plantId);
        var idx = row.hiddenOrderIds.indexOf(orderId);
        if (idx === -1) row.hiddenOrderIds.push(orderId);
        else row.hiddenOrderIds.splice(idx, 1);
        persist();
        renderScheduleView();
      } else if (action === "toggle-show-hidden" && plantId) {
        showHiddenByPlant[plantId] = !showHiddenByPlant[plantId];
        renderScheduleView();
      } else if (action === "open-manual-order" && plantId) {
        openManualFormPlantId = openManualFormPlantId === plantId ? null : plantId;
        renderScheduleView();
      } else if (action === "cancel-manual-order") {
        openManualFormPlantId = null;
        renderScheduleView();
      } else if (action === "delete-manual-order" && plantId && orderId) {
        var r2 = Store.ensurePlantRow(state, selectedDate, plantId);
        r2.manualOrders = r2.manualOrders.filter(function (o) { return o.id !== orderId; });
        persist();
        renderScheduleView();
      } else if (action === "remove-tech" && plantId) {
        var techId = target.getAttribute("data-tech-id");
        var r3 = Store.ensurePlantRow(state, selectedDate, plantId);
        r3.techIds = r3.techIds.filter(function (id) { return id !== techId; });
        if (r3.techIds.length === 0 && !r3.vehicleOverride) {
          r3.vehicleId = "";
        }
        persist();
        renderScheduleView();
      }
    });

    tbody.addEventListener("change", function (e) {
      var target = e.target;
      var action = target.getAttribute("data-action");
      var plantId = target.getAttribute("data-plant-id");
      if (!action || !plantId) return;
      var row = Store.ensurePlantRow(state, selectedDate, plantId);

      if (action === "toggle-no-work") {
        row.noStateWork = !!target.checked;
        persist();
        renderScheduleView();
      } else if (action === "add-tech") {
        var techId = target.value;
        if (techId && row.techIds.indexOf(techId) === -1) {
          row.techIds.push(techId);
          // Auto-fill default vehicle if none manually chosen yet
          if (!row.vehicleId || !row.vehicleOverride) {
            var tech = state.roster.techs.find(function (t) { return t.id === techId; });
            if (tech && tech.defaultVehicleId) {
              row.vehicleId = tech.defaultVehicleId;
              row.vehicleOverride = false;
            }
          }
          persist();
          renderScheduleView();
        }
      } else if (action === "select-vehicle") {
        row.vehicleId = target.value;
        row.vehicleOverride = !!target.value;
        persist();
        renderScheduleView();
      }
    });

    tbody.addEventListener("input", function (e) {
      var target = e.target;
      if (target.getAttribute("data-action") === "edit-leave") {
        var plantId = target.getAttribute("data-plant-id");
        var row = Store.ensurePlantRow(state, selectedDate, plantId);
        row.leaveTime = target.value;
        var mirror = target.nextElementSibling;
        if (mirror && mirror.classList.contains("print-only")) {
          mirror.textContent = row.leaveTime;
        }
        persist();
      }
    });

    tbody.addEventListener("submit", function (e) {
      var form = e.target.closest(".manual-order-form");
      if (!form) return;
      e.preventDefault();
      var plantId = form.getAttribute("data-plant-id");
      var row = Store.ensurePlantRow(state, selectedDate, plantId);
      var fd = new FormData(form);
      var contractor = String(fd.get("contractor") || "").trim();
      if (!contractor) return;
      var releaseTime = String(fd.get("releaseTime") || "").trim();
      var concreteClass = String(fd.get("concreteClass") || "").trim();

      row.manualOrders.push({
        id: Store.makeId("mord"),
        contractor: contractor,
        yards: String(fd.get("yards") || "").trim(),
        concreteClass: concreteClass,
        releaseTime: releaseTime,
        releaseTimeMinutes: Parser.parseTimeToMinutes(releaseTime),
        location: String(fd.get("location") || "").trim(),
        contractPermit: String(fd.get("contractPermit") || "").trim(),
        mixId: String(fd.get("mixId") || "").trim(),
        isManual: true
      });
      if (concreteClass && !state.classRules[concreteClass]) {
        state.classRules[concreteClass] = "show";
      }
      openManualFormPlantId = null;
      persist();
      renderScheduleView();
    });

    // =========================================================
    // SETTINGS & ROSTER EVENTS
    // =========================================================
    var settingsView = document.getElementById("view-settings");

    settingsView.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-settings]");
      if (!btn) return;
      var act = btn.getAttribute("data-settings");
      var id = btn.getAttribute("data-id");

      if (act === "move-plant") {
        var dir = parseInt(btn.getAttribute("data-dir"), 10);
        var idx = state.plants.findIndex(function (p) { return p.id === id; });
        var targetIdx = idx + dir;
        if (idx >= 0 && targetIdx >= 0 && targetIdx < state.plants.length) {
          var tmp = state.plants[idx];
          state.plants[idx] = state.plants[targetIdx];
          state.plants[targetIdx] = tmp;
          state.plants.forEach(function (p, i) { p.order = i; });
          persist();
          renderSettingsView();
        }
      } else if (act === "delete-plant") {
        if (!confirm("Delete this plant from the list?")) return;
        state.plants = state.plants.filter(function (p) { return p.id !== id; });
        state.tabMappings = state.tabMappings.filter(function (m) { return m.plantId !== id; });
        state.plants.forEach(function (p, i) { p.order = i; });
        persist();
        renderSettingsView();
      } else if (act === "delete-mapping") {
        state.tabMappings = state.tabMappings.filter(function (m) { return m.id !== id; });
        persist();
        renderSettingsView();
      } else if (act === "delete-vehicle") {
        state.roster.vehicles = state.roster.vehicles.filter(function (v) { return v.id !== id; });
        state.roster.techs.forEach(function (t) { if (t.defaultVehicleId === id) t.defaultVehicleId = ""; });
        persist();
        renderSettingsView();
      } else if (act === "delete-tech") {
        state.roster.techs = state.roster.techs.filter(function (t) { return t.id !== id; });
        persist();
        renderSettingsView();
      } else if (act === "delete-class-rule") {
        var cls = btn.getAttribute("data-class");
        delete state.classRules[cls];
        persist();
        renderSettingsView();
      }
    });

    settingsView.addEventListener("change", function (e) {
      var el = e.target;
      var act = el.getAttribute("data-settings");
      if (!act) return;
      var id = el.getAttribute("data-id");
      var field = el.getAttribute("data-field");

      if (act === "edit-plant") {
        var p = state.plants.find(function (x) { return x.id === id; });
        if (p) { p[field] = el.value.trim(); persist(); }
      } else if (act === "edit-mapping") {
        var m = state.tabMappings.find(function (x) { return x.id === id; });
        if (m) { m[field] = el.value.trim(); persist(); }
      } else if (act === "edit-vehicle") {
        var v = state.roster.vehicles.find(function (x) { return x.id === id; });
        if (v) { v[field] = el.value.trim(); persist(); renderSettingsView(); }
      } else if (act === "edit-vehicle-active") {
        var va = state.roster.vehicles.find(function (x) { return x.id === id; });
        if (va) { va.active = !!el.checked; persist(); }
      } else if (act === "edit-tech") {
        var t = state.roster.techs.find(function (x) { return x.id === id; });
        if (t) { t[field] = el.value.trim(); persist(); }
      } else if (act === "edit-tech-active") {
        var ta = state.roster.techs.find(function (x) { return x.id === id; });
        if (ta) { ta.active = !!el.checked; persist(); }
      } else if (act === "edit-class-rule") {
        var cls = el.getAttribute("data-class");
        state.classRules[cls] = el.value;
        persist();
      }
    });

    // Add single plant
    document.getElementById("btn-add-plant").addEventListener("click", function () {
      var name = document.getElementById("new-plant-name").value.trim();
      var producer = document.getElementById("new-plant-producer").value.trim();
      var phone = document.getElementById("new-plant-phone").value.trim();
      if (!name) return;
      Store.addPlant(state, name, producer, phone);
      document.getElementById("new-plant-name").value = "";
      document.getElementById("new-plant-producer").value = "";
      document.getElementById("new-plant-phone").value = "";
      persist();
      renderSettingsView();
    });

    // Bulk paste plants
    document.getElementById("btn-bulk-plants").addEventListener("click", function () {
      var ta = document.getElementById("bulk-plants-text");
      var lines = ta.value.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      if (lines.length === 0) return;
      lines.forEach(function (line) {
        var parts = line.split(",");
        var name = parts[0].trim();
        var phone = parts.slice(1).join(",").trim();
        if (name) Store.addPlant(state, name, "", phone);
      });
      ta.value = "";
      persist();
      renderSettingsView();
    });

    // Add tab mapping
    document.getElementById("btn-add-mapping").addEventListener("click", function () {
      var fac = document.getElementById("new-mapping-facility").value.trim();
      var tab = document.getElementById("new-mapping-tab").value.trim();
      var plantId = document.getElementById("new-mapping-plant").value;
      if (!tab || !plantId) return;
      Store.setTabMapping(state, fac, tab, plantId);
      document.getElementById("new-mapping-facility").value = "";
      document.getElementById("new-mapping-tab").value = "";
      persist();
      renderSettingsView();
    });

    // Add vehicle
    document.getElementById("btn-add-vehicle").addEventListener("click", function () {
      var label = document.getElementById("new-vehicle-label").value.trim();
      var notes = document.getElementById("new-vehicle-notes").value.trim();
      if (!label) return;
      state.roster.vehicles.push({ id: Store.makeId("veh"), label: label, notes: notes, active: true });
      document.getElementById("new-vehicle-label").value = "";
      document.getElementById("new-vehicle-notes").value = "";
      persist();
      renderSettingsView();
    });

    // Bulk paste vehicles
    document.getElementById("btn-bulk-vehicles").addEventListener("click", function () {
      var ta = document.getElementById("bulk-vehicles-text");
      var lines = ta.value.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      if (lines.length === 0) return;
      lines.forEach(function (line) {
        var parts = line.split(",");
        var label = parts[0].trim();
        var notes = parts.slice(1).join(",").trim();
        if (label) state.roster.vehicles.push({ id: Store.makeId("veh"), label: label, notes: notes, active: true });
      });
      ta.value = "";
      persist();
      renderSettingsView();
    });

    // Add tech
    document.getElementById("btn-add-tech").addEventListener("click", function () {
      var name = document.getElementById("new-tech-name").value.trim();
      var defaultVehicleId = document.getElementById("new-tech-vehicle").value;
      if (!name) return;
      var email = document.getElementById("new-tech-email").value.trim();
      var phone = document.getElementById("new-tech-phone").value.trim();
      Store.addTech(state, name, defaultVehicleId, email, phone);
      document.getElementById("new-tech-name").value = "";
      document.getElementById("new-tech-email").value = "";
      document.getElementById("new-tech-phone").value = "";
      persist();
      renderSettingsView();
    });

    // Bulk paste techs (Name[, Default Vehicle[, Email[, Phone]]])
    document.getElementById("btn-bulk-techs").addEventListener("click", function () {
      var ta = document.getElementById("bulk-techs-text");
      var entries = Store.parseBulkTechLines(ta.value);
      if (entries.length === 0) return;
      entries.forEach(function (e) {
        var vehId = e.vehicleLabel ? Store.ensureVehicleByLabel(state, e.vehicleLabel) : "";
        Store.addTech(state, e.name, vehId, e.email, e.phone);
      });
      ta.value = "";
      persist();
      renderSettingsView();
    });

    // Email & Notification Settings
    document.getElementById("btn-save-email-settings").addEventListener("click", function () {
      var n = Store.normalizeNotificationSettings(state.notifications);
      var dist = Notify.splitEmails(document.getElementById("distribution-emails-text").value);
      var fwd = Notify.splitEmails(document.getElementById("allowed-forwarders-text").value);
      n.distributionEmails = dist;
      n.allowedForwarders = fwd;
      n.sourceMailboxNote = document.getElementById("source-mailbox-note").value.trim();
      n.dispatchEnabled = document.getElementById("dispatch-enabled").checked;
      var t = document.getElementById("dispatch-time").value;
      n.dispatchTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : "17:00";
      n.dispatchTimezone = document.getElementById("dispatch-timezone").value || "America/New_York";
      n.recipientMode = document.getElementById("dispatch-recipient-mode").value === "assigned" ? "assigned" : "all";
      n.emailEnabled = document.getElementById("dispatch-email-enabled").checked;
      n.smsEnabled = document.getElementById("dispatch-sms-enabled").checked;
      state.notifications = n;
      persist({ immediate: true });
      var bad = dist.concat(fwd).filter(function (e) { return !Notify.looksLikeEmail(e) && !/^\*?@[\w.-]+\.[a-z]{2,}$/i.test(e); });
      document.getElementById("email-settings-status").textContent = "Saved." + (bad.length ? " Check format: " + bad.join(", ") : "");
    });

    document.getElementById("btn-dispatch-now").addEventListener("click", function () {
      var out = document.getElementById("dispatch-now-result");
      var btn = document.getElementById("btn-dispatch-now");
      var date = document.getElementById("dispatch-now-date").value || nextWeekdayIso(todayInZone("America/New_York"));
      var testEmail = document.getElementById("dispatch-test-email").value.trim();
      out.hidden = false;
      if (backend.kind === "demo") {
        out.textContent = "Demo mode: no email or text is sent.\nWould dispatch the schedule for " + date + (testEmail ? " as a test to " + testEmail : " to the configured recipients") + ".\nConnect Supabase and deploy the daily-dispatch Edge Function to send for real.";
        backend.logDispatch({ trigger: testEmail ? "test" : "manual", scheduleDate: date, status: "skipped", emailStatus: "demo mode", smsStatus: "demo mode", recipients: testEmail ? [testEmail] : [], error: "Demo mode - nothing sent" })
          .then(function () { return backend.save(state); }).then(renderLogs);
        return;
      }
      if (!testEmail && !confirm("Send the schedule for " + date + " now to the real recipients?")) { out.hidden = true; return; }
      btn.disabled = true;
      out.textContent = "Sending…";
      // Make sure pending edits are saved before the server builds the email.
      if (saveTimer) { clearTimeout(saveTimer); doSave(); }
      saveChain.then(function () {
        return backend.dispatch({ date: date, force: true, testEmail: testEmail || undefined });
      }).then(function (res) {
        btn.disabled = false;
        out.textContent = describeDispatch(res) + "\n\n" + JSON.stringify(res, null, 2);
        renderLogs();
      }).catch(function (err) {
        btn.disabled = false;
        out.textContent = "Dispatch failed: " + (err && err.message ? err.message : String(err));
      });
    });

    document.getElementById("btn-refresh-logs").addEventListener("click", renderLogs);

    // Add class rule
    document.getElementById("btn-add-class-rule").addEventListener("click", function () {
      var cls = document.getElementById("new-class-name").value.trim();
      var rule = document.getElementById("new-class-rule").value;
      if (!cls) return;
      state.classRules[cls] = rule;
      document.getElementById("new-class-name").value = "";
      persist();
      renderSettingsView();
    });

    // Backup export/import/reset
    document.getElementById("btn-export-backup").addEventListener("click", function () {
      var json = Store.exportBackupJson(state);
      triggerDownload("concrete-schedule-backup-" + Store.todayIso() + ".json", json, "application/json");
    });

    var backupInput = document.getElementById("backup-file-input");
    document.getElementById("btn-import-backup").addEventListener("click", function () {
      backupInput.value = "";
      backupInput.click();
    });
    backupInput.addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      file.text().then(function (txt) {
        var imported = Store.parseBackupJson(txt);
        if (!confirm("Import this backup? It replaces the current plants, roster, settings, and schedules" + (backend.kind === "supabase" ? " for everyone signed in" : "") + ".")) return;
        state = imported;
        selectedDate = state.ui.lastSelectedDate || Store.todayIso();
        persist({ replaceAll: true, immediate: true });
        recordImport({ source: "backup", fileName: file.name, message: "Imported JSON backup" });
        renderSettingsView();
        renderScheduleView();
        setBanner("info", "Backup imported successfully from <strong>" + esc(file.name) + "</strong>.");
      }).catch(function (err) {
        setBanner("danger", "Backup import failed: " + esc(err && err.message ? err.message : String(err)));
      });
    });

    document.getElementById("btn-reset-data").addEventListener("click", function () {
      if (!confirm("Reset all schedules, roster, and custom settings back to initial defaults?")) return;
      state = Store.createDefaultState();
      selectedDate = Store.todayIso();
      Promise.resolve(backend.resetAll()).then(function () { return backend.load(); }).then(function (st) {
        state = st;
        renderSettingsView();
        renderScheduleView();
      }).catch(function (err) { setBanner("danger", "Reset failed: " + esc(err.message || err)); });
      intakeFolderName = "";
      intakeFolderHandle = null;
      updateFolderSyncButtons();
      renderSettingsView();
      renderScheduleView();
      setBanner("info", "App data reset to defaults.");
    });
  }

  var bound = false;
  async function startApp(opts) {
    backend = opts.backend;
    state = opts.state;
    selectedDate = (state.ui && state.ui.lastSelectedDate) ? state.ui.lastSelectedDate : Store.todayIso();
    if (!bound) {
      bindEvents();
      bound = true;
    }
    renderScheduleView();
  }

  function stopApp() {
    backend = null;
  }

  return { startApp: startApp, applyRemoteState: applyRemoteState, setBanner: setBanner, getState: function () { return state; } };
}(typeof globalThis !== "undefined" ? globalThis : window));

export default ConcreteUI;
