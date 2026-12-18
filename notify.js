// Adapted from standalone concrete-schedule-app/src/notify.js (UMD wrapper removed).
import ConcreteStore from "./model.js";
const ConcreteNotify = (function (Store) {
"use strict";
  "use strict";

  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  // Conservative mailto length limit; Outlook/Windows truncate very long mailto URLs.
  var MAILTO_SAFE_LENGTH = 1900;

  function formatLongDate(isoDate) {
    var p = String(isoDate || "").split("-");
    if (p.length !== 3) return String(isoDate || "");
    var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    if (isNaN(d.getTime())) return String(isoDate);
    return DAYS[d.getDay()] + ", " + MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }

  function formatShortDate(isoDate) {
    var p = String(isoDate || "").split("-");
    if (p.length !== 3) return String(isoDate || "");
    return parseInt(p[1], 10) + "/" + parseInt(p[2], 10);
  }

  function escHtml(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function splitEmails(text) {
    var seen = {};
    var out = [];
    String(text || "").split(/[\s,;]+/).forEach(function (e) {
      var t = e.trim();
      if (!t) return;
      var k = t.toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      out.push(t);
    });
    return out;
  }

  function looksLikeEmail(s) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || "").trim());
  }

  function visibleOrders(state, row) {
    if (!row || row.noStateWork) return [];
    return Store.getSortedOrdersForRow(row).filter(function (o) {
      if ((row.hiddenOrderIds || []).indexOf(o.id) !== -1) return false;
      return Store.getClassRule(state, o.concreteClass) !== "hide";
    });
  }

  /**
   * Structured snapshot of one day's schedule used by every notification format.
   */
  function buildDaySnapshot(state, date) {
    var day = state.schedules[date] || { comments: "", notes: [], rows: {} };
    var rows = day.rows || {};
    var techById = {};
    state.roster.techs.forEach(function (t) { techById[t.id] = t; });
    var vehById = {};
    state.roster.vehicles.forEach(function (v) { vehById[v.id] = v; });

    var plants = state.plants.map(function (plant) {
      var row = rows[plant.id] || null;
      var noStateWork = !!(row && row.noStateWork);
      var orders = visibleOrders(state, row).map(function (o) {
        return {
          contractor: o.contractor || "",
          yards: o.yards || "",
          concreteClass: o.concreteClass || "",
          releaseTime: o.releaseTime || "",
          location: o.location || "",
          mixId: o.mixId || "",
          flagged: Store.getClassRule(state, o.concreteClass) === "flag",
          compact: Store.formatCompactOrder(o)
        };
      });
      var techs = (!noStateWork && row ? (row.techIds || []) : []).map(function (id) {
        var t = techById[id];
        return { id: id, name: t ? t.name : id, email: t ? (t.email || "") : "", phone: t ? (t.phone || "") : "", active: t ? t.active !== false : true };
      });
      var vehicle = !noStateWork && row && row.vehicleId ? (vehById[row.vehicleId] ? vehById[row.vehicleId].label : row.vehicleId) : "";
      return {
        plantId: plant.id,
        name: plant.name,
        phone: plant.phone || "",
        noStateWork: noStateWork,
        leaveTime: noStateWork || !row ? "" : (row.leaveTime || ""),
        orders: orders,
        ordersSummary: noStateWork ? "" : orders.map(function (o) { return o.compact; }).join("; "),
        techs: techs,
        personnel: techs.map(function (t) { return t.name; }).join(", "),
        vehicle: vehicle
      };
    });

    var notes = (day.notes || []).map(function (n) {
      return { label: (n.facility ? n.facility + " - " : "") + (n.tabName || ""), text: n.text || "" };
    });

    return {
      date: date,
      formattedDate: formatLongDate(date),
      plants: plants,
      comments: (day.comments || "").trim(),
      notes: notes
    };
  }

  function buildSubject(snap) {
    return "Concrete Section Daily Schedule - " + snap.formattedDate;
  }

  function buildScheduleText(snap) {
    var lines = [];
    lines.push("CONCRETE SECTION DAILY SCHEDULE");
    lines.push(snap.formattedDate);
    lines.push("");
    snap.plants.forEach(function (p) {
      var head = p.name + (p.phone ? " (" + p.phone + ")" : "");
      lines.push(head);
      if (p.noStateWork) {
        lines.push("  No state work");
        lines.push("");
        return;
      }
      lines.push("  Leave Time: " + (p.leaveTime || "-"));
      if (p.orders.length === 0) {
        lines.push("  Orders: none");
      } else {
        lines.push("  Orders:");
        p.orders.forEach(function (o) {
          var extra = [];
          if (o.location && !/^(na|n\/a)$/i.test(o.location.trim())) extra.push(o.location.trim());
          lines.push("    - " + o.compact + (o.flagged ? " [FLAG]" : "") + (extra.length ? " (" + extra.join("; ") + ")" : ""));
        });
      }
      lines.push("  Personnel: " + (p.personnel || "-"));
      lines.push("  Vehicle: " + (p.vehicle || "-"));
      lines.push("");
    });
    if (snap.comments) {
      lines.push("COMMENTS");
      lines.push(snap.comments);
      lines.push("");
    }
    if (snap.notes.length) {
      lines.push("DMF-16 NOTES");
      snap.notes.forEach(function (n) {
        lines.push("- " + n.label + ": " + n.text.replace(/\s*\n\s*/g, " "));
      });
      lines.push("");
    }
    return lines.join("\n").replace(/\n+$/, "\n");
  }

  function buildScheduleHtml(snap) {
    var th = 'style="border:1px solid #8a97a8;background:#eef2f7;padding:6px 8px;text-align:left;font-weight:bold;"';
    var td = 'style="border:1px solid #8a97a8;padding:6px 8px;vertical-align:top;"';
    var tdMuted = 'style="border:1px solid #8a97a8;padding:6px 8px;vertical-align:top;color:#667085;font-style:italic;"';
    var h = [];
    h.push('<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1a2433;">');
    h.push('<h2 style="margin:0 0 2px 0;font-size:18px;">Concrete Section Daily Schedule</h2>');
    h.push('<p style="margin:0 0 10px 0;font-size:15px;"><strong>' + escHtml(snap.formattedDate) + '</strong></p>');
    h.push('<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;font-family:Segoe UI,Arial,sans-serif;font-size:13px;">');
    h.push("<thead><tr><th " + th + ">Plant</th><th " + th + ">Leave Time</th><th " + th + ">Orders / Yards</th><th " + th + ">Personnel</th><th " + th + ">Vehicle</th></tr></thead><tbody>");
    snap.plants.forEach(function (p) {
      var plantCell = "<strong>" + escHtml(p.name) + "</strong>" + (p.phone ? '<br><span style="color:#556375;font-size:12px;">' + escHtml(p.phone) + "</span>" : "");
      if (p.noStateWork) {
        h.push("<tr><td " + td + ">" + plantCell + "</td><td " + td + "></td><td " + tdMuted + ">No state work</td><td " + td + "></td><td " + td + "></td></tr>");
        return;
      }
      var ordersCell;
      if (p.orders.length === 0) {
        ordersCell = '<span style="color:#667085;font-style:italic;">No orders</span>';
      } else {
        ordersCell = p.orders.map(function (o) {
          var loc = o.location && !/^(na|n\/a)$/i.test(o.location.trim()) ? ' <span style="color:#556375;">- ' + escHtml(o.location.trim()) + "</span>" : "";
          return escHtml(o.compact) + (o.flagged ? ' <span style="background:#fde68a;color:#78350f;font-size:11px;padding:0 4px;">FLAG</span>' : "") + loc;
        }).join("<br>");
      }
      h.push("<tr><td " + td + ">" + plantCell + "</td><td " + td + ">" + escHtml(p.leaveTime) + "</td><td " + (p.orders.length ? td : tdMuted) + ">" + ordersCell + "</td><td " + td + ">" + escHtml(p.personnel) + "</td><td " + td + ">" + escHtml(p.vehicle) + "</td></tr>");
    });
    h.push("</tbody></table>");
    if (snap.comments) {
      h.push('<p style="margin:12px 0 2px 0;"><strong>Comments</strong></p>');
      h.push('<p style="margin:0;white-space:pre-wrap;">' + escHtml(snap.comments).replace(/\n/g, "<br>") + "</p>");
    }
    if (snap.notes.length) {
      h.push('<p style="margin:12px 0 2px 0;"><strong>DMF-16 Notes</strong></p><ul style="margin:0;padding-left:18px;">');
      snap.notes.forEach(function (n) {
        h.push("<li><strong>" + escHtml(n.label) + ":</strong> " + escHtml(n.text).replace(/\n/g, "<br>") + "</li>");
      });
      h.push("</ul>");
    }
    h.push("</div>");
    return h.join("\n");
  }

  /**
   * One entry per technician assigned on the day (a tech on two plants gets one combined message).
   */
  function buildTechNotifications(state, snap) {
    var order = [];
    var byId = {};
    snap.plants.forEach(function (p) {
      if (p.noStateWork) return;
      p.techs.forEach(function (t) {
        if (!byId[t.id]) {
          byId[t.id] = { tech: t, plants: [] };
          order.push(t.id);
        }
        byId[t.id].plants.push(p);
      });
    });
    return order.map(function (id) {
      var e = byId[id];
      var roster = state.roster.techs.filter(function (t) { return t.id === id; })[0] || {};
      var plantNames = e.plants.map(function (p) { return p.name; });
      var leaveTimes = e.plants.map(function (p) { return p.leaveTime || "-"; });
      var vehicles = e.plants.map(function (p) { return p.vehicle || "-"; });
      var ordersSummary = e.plants.map(function (p) {
        return (e.plants.length > 1 ? p.name + ": " : "") + (p.ordersSummary || "no orders");
      }).join(" | ");

      var sms = ["Concrete " + formatShortDate(snap.date) + ":", e.tech.name];
      e.plants.forEach(function (p) {
        sms.push(p.name + " | Leave " + (p.leaveTime || "-") + " | Veh " + (p.vehicle || "-"));
        if (p.orders.length === 0) {
          sms.push("No orders");
        } else {
          p.orders.forEach(function (o) { sms.push("- " + o.compact); });
        }
      });
      var smsText = sms.join("\n");

      return {
        techId: id,
        name: e.tech.name,
        email: roster.email || "",
        phone: roster.phone || "",
        active: roster.active !== false,
        vehicle: vehicles.join(" / "),
        leaveTime: leaveTimes.join(" / "),
        plants: plantNames,
        ordersSummary: ordersSummary,
        smsText: smsText
      };
    });
  }

  /**
   * Recipient list.
   * mode "all": every active tech with an email + extra distribution emails.
   * mode "assigned": techs assigned that day who have an email + extra distribution emails.
   */
  function buildRecipients(state, techNotifications, mode) {
    var list = [];
    var seen = {};
    function add(email, label, kind) {
      var e = String(email || "").trim();
      if (!e) return;
      var k = e.toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      list.push({ email: e, label: label, kind: kind, valid: looksLikeEmail(e) });
    }
    if (mode === "assigned") {
      techNotifications.forEach(function (t) { add(t.email, t.name, "tech"); });
    } else {
      state.roster.techs.forEach(function (t) {
        if (t.active === false) return;
        add(t.email, t.name, "tech");
      });
    }
    var extra = (state.notifications && state.notifications.distributionEmails) || [];
    extra.forEach(function (e) { add(e, "Distribution", "distribution"); });
    return list;
  }

  function buildMailto(recipients, subject, body) {
    var to = recipients.join(";");
    var url = "mailto:" + encodeURIComponent(to).replace(/%3B/gi, ";").replace(/%40/gi, "@") +
      "?subject=" + encodeURIComponent(subject) +
      "&body=" + encodeURIComponent(body);
    return { url: url, length: url.length, tooLong: url.length > MAILTO_SAFE_LENGTH };
  }

  function buildDispatch(state, date, mode) {
    var snap = buildDaySnapshot(state, date);
    var techs = buildTechNotifications(state, snap);
    var recipients = buildRecipients(state, techs, mode || "all");
    var emails = recipients.filter(function (r) { return r.valid; }).map(function (r) { return r.email; });
    var subject = buildSubject(snap);
    return {
      schema: "concrete-dispatch-v1",
      generatedAt: new Date().toISOString(),
      scheduleDate: date,
      formattedDate: snap.formattedDate,
      subject: subject,
      recipientMode: mode || "all",
      allRecipientEmails: emails,
      allRecipientEmailsSemicolon: emails.join(";"),
      fullScheduleText: buildScheduleText(snap),
      fullScheduleHtml: buildScheduleHtml(snap),
      techNotifications: techs.map(function (t) {
        return {
          name: t.name,
          email: t.email,
          phone: t.phone,
          vehicle: t.vehicle,
          leaveTime: t.leaveTime,
          plants: t.plants,
          ordersSummary: t.ordersSummary,
          smsText: t.smsText
        };
      }),
      comments: snap.comments,
      dmf16Notes: snap.notes
    };
  }

  function dispatchFileName(date) {
    return "dispatch-" + date + ".json";
  }

  return {
    MAILTO_SAFE_LENGTH: MAILTO_SAFE_LENGTH,
    formatLongDate: formatLongDate,
    splitEmails: splitEmails,
    looksLikeEmail: looksLikeEmail,
    buildDaySnapshot: buildDaySnapshot,
    buildSubject: buildSubject,
    buildScheduleText: buildScheduleText,
    buildScheduleHtml: buildScheduleHtml,
    buildTechNotifications: buildTechNotifications,
    buildRecipients: buildRecipients,
    buildMailto: buildMailto,
    buildDispatch: buildDispatch,
    dispatchFileName: dispatchFileName
  };
})(ConcreteStore);
export default ConcreteNotify;
