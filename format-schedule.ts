// Builds the daily schedule email (text + HTML) and per-tech SMS text.
// Mirrors web/src/lib/notify.js from the standalone app.
// @ts-nocheck

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatLongDate(iso) {
  const p = String(iso || "").split("-").map(Number);
  if (p.length !== 3) return String(iso || "");
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return DAYS[d.getUTCDay()] + ", " + MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
}
function shortDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 ? Number(p[1]) + "/" + Number(p[2]) : iso;
}
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function compact(o) {
  return [o.contractor, o.yards, o.concrete_class, o.release_time].filter(Boolean).join(" ");
}

export function classRule(rules, cls) {
  if (!cls) return "show";
  const c = String(cls).trim();
  if (rules[c]) return rules[c];
  const k = Object.keys(rules).find((x) => x.toLowerCase() === c.toLowerCase());
  return k ? rules[k] : "show";
}

/** data: { plants, techs, vehicles, classRules, day, rows, orders } from DB */
export function buildSnapshot(data, date) {
  const techById = Object.fromEntries(data.techs.map((t) => [t.id, t]));
  const vehById = Object.fromEntries(data.vehicles.map((v) => [v.id, v]));
  const plants = data.plants.map((plant) => {
    const row = data.rows.find((r) => r.plant_id === plant.id) || null;
    const noStateWork = !!(row && row.no_state_work);
    const hidden = new Set(row && Array.isArray(row.hidden_order_ids) ? row.hidden_order_ids : []);
    const orders = noStateWork ? [] : data.orders
      .filter((o) => o.plant_id === plant.id && !hidden.has(o.id) && classRule(data.classRules, o.concrete_class) !== "hide")
      .sort((a, b) => {
        const am = typeof a.release_time_minutes === "number" ? a.release_time_minutes : 99999;
        const bm = typeof b.release_time_minutes === "number" ? b.release_time_minutes : 99999;
        if (am !== bm) return am - bm;
        return (a.import_index || 0) - (b.import_index || 0);
      })
      .map((o) => ({
        location: o.location || "",
        flagged: classRule(data.classRules, o.concrete_class) === "flag",
        compact: compact(o)
      }));
    const techs = (!noStateWork && row && Array.isArray(row.tech_ids) ? row.tech_ids : []).map((id) => {
      const t = techById[id];
      return { id, name: t ? t.name : id, email: t ? t.email || "" : "", phone: t ? t.state_phone || "" : "" };
    });
    const vehicle = !noStateWork && row && row.vehicle_id ? (vehById[row.vehicle_id] ? vehById[row.vehicle_id].label : row.vehicle_id) : "";
    return {
      plantId: plant.id,
      name: plant.name,
      phone: plant.phone || "",
      noStateWork,
      leaveTime: noStateWork || !row ? "" : row.leave_time || "",
      orders,
      ordersSummary: noStateWork ? "" : orders.map((o) => o.compact).join("; "),
      techs,
      personnel: techs.map((t) => t.name).join(", "),
      vehicle
    };
  });
  const notes = (data.day && Array.isArray(data.day.form_notes) ? data.day.form_notes : []).map((n) => ({
    label: (n.facility ? n.facility + " - " : "") + (n.tabName || ""),
    text: n.text || ""
  }));
  return { date, formattedDate: formatLongDate(date), plants, comments: ((data.day && data.day.comments) || "").trim(), notes };
}

export function buildSubject(snap) {
  return "Concrete Section Daily Schedule - " + snap.formattedDate;
}

export function buildScheduleText(snap) {
  const lines = ["CONCRETE SECTION DAILY SCHEDULE", snap.formattedDate, ""];
  snap.plants.forEach((p) => {
    lines.push(p.name + (p.phone ? " (" + p.phone + ")" : ""));
    if (p.noStateWork) { lines.push("  No state work", ""); return; }
    lines.push("  Leave Time: " + (p.leaveTime || "-"));
    if (!p.orders.length) lines.push("  Orders: none");
    else {
      lines.push("  Orders:");
      p.orders.forEach((o) => {
        const loc = o.location && !/^(na|n\/a)$/i.test(o.location.trim()) ? " (" + o.location.trim() + ")" : "";
        lines.push("    - " + o.compact + (o.flagged ? " [FLAG]" : "") + loc);
      });
    }
    lines.push("  Personnel: " + (p.personnel || "-"));
    lines.push("  Vehicle: " + (p.vehicle || "-"));
    lines.push("");
  });
  if (snap.comments) lines.push("COMMENTS", snap.comments, "");
  if (snap.notes.length) {
    lines.push("DMF-16 NOTES");
    snap.notes.forEach((n) => lines.push("- " + n.label + ": " + n.text.replace(/\s*\n\s*/g, " ")));
    lines.push("");
  }
  return lines.join("\n").replace(/\n+$/, "\n");
}

export function buildScheduleHtml(snap) {
  const th = 'style="border:1px solid #8a97a8;background:#eef2f7;padding:6px 8px;text-align:left;font-weight:bold;"';
  const td = 'style="border:1px solid #8a97a8;padding:6px 8px;vertical-align:top;"';
  const tdMuted = 'style="border:1px solid #8a97a8;padding:6px 8px;vertical-align:top;color:#667085;font-style:italic;"';
  const h = ['<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1a2433;">',
    '<h2 style="margin:0 0 2px 0;font-size:18px;">Concrete Section Daily Schedule</h2>',
    '<p style="margin:0 0 10px 0;font-size:15px;"><strong>' + esc(snap.formattedDate) + "</strong></p>",
    '<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;font-family:Segoe UI,Arial,sans-serif;font-size:13px;">',
    "<thead><tr><th " + th + ">Plant</th><th " + th + ">Leave Time</th><th " + th + ">Orders / Yards</th><th " + th + ">Personnel</th><th " + th + ">Vehicle</th></tr></thead><tbody>"];
  snap.plants.forEach((p) => {
    const plantCell = "<strong>" + esc(p.name) + "</strong>" + (p.phone ? '<br><span style="color:#556375;font-size:12px;">' + esc(p.phone) + "</span>" : "");
    if (p.noStateWork) {
      h.push("<tr><td " + td + ">" + plantCell + "</td><td " + td + "></td><td " + tdMuted + ">No state work</td><td " + td + "></td><td " + td + "></td></tr>");
      return;
    }
    let ordersCell;
    if (!p.orders.length) ordersCell = '<span style="color:#667085;font-style:italic;">No orders</span>';
    else ordersCell = p.orders.map((o) => {
      const loc = o.location && !/^(na|n\/a)$/i.test(o.location.trim()) ? ' <span style="color:#556375;">- ' + esc(o.location.trim()) + "</span>" : "";
      return esc(o.compact) + (o.flagged ? ' <span style="background:#fde68a;color:#78350f;font-size:11px;padding:0 4px;">FLAG</span>' : "") + loc;
    }).join("<br>");
    h.push("<tr><td " + td + ">" + plantCell + "</td><td " + td + ">" + esc(p.leaveTime) + "</td><td " + (p.orders.length ? td : tdMuted) + ">" + ordersCell + "</td><td " + td + ">" + esc(p.personnel) + "</td><td " + td + ">" + esc(p.vehicle) + "</td></tr>");
  });
  h.push("</tbody></table>");
  if (snap.comments) h.push('<p style="margin:12px 0 2px 0;"><strong>Comments</strong></p><p style="margin:0;white-space:pre-wrap;">' + esc(snap.comments).replace(/\n/g, "<br>") + "</p>");
  if (snap.notes.length) {
    h.push('<p style="margin:12px 0 2px 0;"><strong>DMF-16 Notes</strong></p><ul style="margin:0;padding-left:18px;">');
    snap.notes.forEach((n) => h.push("<li><strong>" + esc(n.label) + ":</strong> " + esc(n.text).replace(/\n/g, "<br>") + "</li>"));
    h.push("</ul>");
  }
  h.push("</div>");
  return h.join("\n");
}

export function buildTechNotifications(snap) {
  const order = [];
  const byId = {};
  snap.plants.forEach((p) => {
    if (p.noStateWork) return;
    p.techs.forEach((t) => {
      if (!byId[t.id]) { byId[t.id] = { tech: t, plants: [] }; order.push(t.id); }
      byId[t.id].plants.push(p);
    });
  });
  return order.map((id) => {
    const e = byId[id];
    const sms = ["Concrete " + shortDate(snap.date) + ":", e.tech.name];
    e.plants.forEach((p) => {
      sms.push(p.name + " | Leave " + (p.leaveTime || "-") + " | Veh " + (p.vehicle || "-"));
      if (!p.orders.length) sms.push("No orders");
      else p.orders.forEach((o) => sms.push("- " + o.compact));
    });
    return { techId: id, name: e.tech.name, email: e.tech.email, phone: e.tech.phone, smsText: sms.join("\n") };
  });
}

export function buildRecipients(techs, assigned, distribution, mode) {
  const out = [];
  const seen = new Set();
  const add = (e) => {
    const t = String(e || "").trim();
    if (!t || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase());
    out.push(t);
  };
  if (mode === "assigned") assigned.forEach((t) => add(t.email));
  else techs.forEach((t) => { if (t.active !== false) add(t.email); });
  (distribution || []).forEach(add);
  return out;
}

/** Normalize a US phone to E.164 for Twilio. */
export function toE164(phone) {
  const raw = String(phone || "").trim();
  if (!raw) return "";
  if (raw.startsWith("+")) return "+" + raw.slice(1).replace(/\D/g, "");
  const d = raw.replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  return d ? "+" + d : "";
}
