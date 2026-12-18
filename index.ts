// daily-dispatch — emails (Resend) and optionally texts (Twilio) the schedule.
//
// Callers:
//   * pg_cron every 15 min on weekdays, with header x-cron-secret = CRON_SECRET
//     (or Authorization: Bearer <service role key>). Sends only when Settings say so,
//     the America/New_York time has reached the configured send time, it is a weekday,
//     and it has not already auto-sent today.
//   * A signed-in user clicking "Send Test / Dispatch Now" in the app, with body
//     { date, force: true, testEmail?, mode? }.
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildSnapshot, buildSubject, buildScheduleText, buildScheduleHtml,
  buildTechNotifications, buildRecipients, toE164
} from "../_shared/format-schedule.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a || ""));
  const y = new TextEncoder().encode(String(b || ""));
  if (!x.length || x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

function zonedParts(date, tz) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23"
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    date: p.year + "-" + p.month + "-" + p.day,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: p.weekday,
    label: p.weekday + " " + p.hour + ":" + p.minute + " " + tz
  };
}

function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
function dow(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
/** Next weekday after iso (Fri -> Mon, Sat -> Mon, Sun -> Mon). */
function nextWeekday(iso) {
  let n = addDays(iso, 1);
  while (dow(n) === 0 || dow(n) === 6) n = addDays(n, 1);
  return n;
}

async function loadDay(db, date) {
  const [plants, techs, vehicles, rules, day, rows, orders] = await Promise.all([
    db.from("plants").select("*").order("sort_order"),
    db.from("roster_techs").select("*").order("sort_order"),
    db.from("roster_vehicles").select("*"),
    db.from("class_rules").select("*"),
    db.from("daily_schedules").select("*").eq("schedule_date", date).maybeSingle(),
    db.from("schedule_plant_rows").select("*").eq("schedule_date", date),
    db.from("schedule_orders").select("*").eq("schedule_date", date)
  ]);
  for (const r of [plants, techs, vehicles, rules, rows, orders]) if (r.error) throw new Error(r.error.message);
  const classRules = {};
  (rules.data || []).forEach((r) => { classRules[r.concrete_class] = r.rule; });
  return {
    plants: plants.data || [], techs: techs.data || [], vehicles: vehicles.data || [], classRules,
    day: day.data || null, rows: rows.data || [], orders: orders.data || []
  };
}

async function sendEmail(to, subject, html, text) {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("DISPATCH_FROM_EMAIL");
  if (!key) return { ok: false, error: "RESEND_API_KEY secret is not set." };
  if (!from) return { ok: false, error: "DISPATCH_FROM_EMAIL secret is not set." };
  if (!to.length) return { ok: false, error: "No recipients have an email address." };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, html, text })
  });
  const body = await r.text();
  if (!r.ok) return { ok: false, error: "Resend " + r.status + ": " + body.slice(0, 400) };
  let id = "";
  try { id = JSON.parse(body).id || ""; } catch (_) { /* ignore */ }
  return { ok: true, id };
}

async function sendSms(to, body) {
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const token = Deno.env.get("TWILIO_AUTH_TOKEN");
  const from = Deno.env.get("TWILIO_FROM_NUMBER");
  const form = new URLSearchParams({ To: to, From: from, Body: body });
  const r = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + sid + "/Messages.json", {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(sid + ":" + token), "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });
  if (!r.ok) return { ok: false, error: "Twilio " + r.status + ": " + (await r.text()).slice(0, 300) };
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const cronSecret = Deno.env.get("CRON_SECRET") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const isCron = (cronSecret && safeEqual(req.headers.get("x-cron-secret"), cronSecret)) ||
    (serviceKey && safeEqual(bearer, serviceKey)) ||
    (cronSecret && safeEqual(bearer, cronSecret));

  let userId = null;
  if (!isCron && bearer) {
    const { data } = await db.auth.getUser(bearer);
    if (data && data.user) userId = data.user.id;
  }
  if (!isCron && !userId) return json({ error: "Unauthorized" }, 401);

  let body = {};
  try { body = await req.json(); } catch (_) { body = {}; }

  const { data: settingsRow, error: sErr } = await db.from("app_settings").select("*").eq("id", "default").maybeSingle();
  if (sErr) return json({ error: sErr.message }, 500);
  const s = settingsRow || {};
  const tz = s.dispatch_timezone || "America/New_York";
  const now = zonedParts(new Date(), tz);
  const trigger = isCron ? "cron" : (body.testEmail ? "test" : "manual");

  // ---- Cron gating (manual/test sends from the app skip these checks) ----
  if (isCron && !body.force) {
    const [hh, mm] = String(s.dispatch_time || "17:00").split(":").map(Number);
    const target = hh * 60 + mm;
    let reason = "";
    if (!s.dispatch_enabled) reason = "Auto-send is turned off in Settings.";
    else if (now.weekday === "Sat" || now.weekday === "Sun") reason = "Weekend.";
    else if (now.minutes < target) reason = "Before the configured send time (" + (s.dispatch_time || "17:00") + " " + tz + ").";
    else if (now.minutes > target + 180) reason = "More than 3 hours after the configured send time; not sending late.";
    else if (s.last_auto_dispatch_on === now.date) reason = "Already auto-sent today.";
    if (reason) return json({ ok: true, skipped: true, reason, now: now.label });
    // Claim today's send so overlapping cron runs cannot double-send.
    let claim = db.from("app_settings").update({ last_auto_dispatch_on: now.date }).eq("id", "default");
    claim = s.last_auto_dispatch_on ? claim.eq("last_auto_dispatch_on", s.last_auto_dispatch_on) : claim.is("last_auto_dispatch_on", null);
    const { data: claimed } = await claim.select("id");
    if (!claimed || !claimed.length) return json({ ok: true, skipped: true, reason: "Another run already claimed today." });
  }

  const scheduleDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : nextWeekday(now.date);
  const mode = body.mode === "assigned" || body.mode === "all" ? body.mode : (s.recipient_mode === "assigned" ? "assigned" : "all");

  try {
    const data = await loadDay(db, scheduleDate);
    const snap = buildSnapshot(data, scheduleDate);
    const techNotes = buildTechNotifications(snap);
    const subject = (trigger === "test" ? "[TEST] " : "") + buildSubject(snap);
    const text = buildScheduleText(snap);
    const html = buildScheduleHtml(snap);

    const errors = [];
    let recipients = [];
    let emailStatus = "disabled";
    if (body.testEmail) {
      recipients = [String(body.testEmail).trim()];
      const res = await sendEmail(recipients, subject, html, text);
      emailStatus = res.ok ? "sent test to " + recipients[0] : "error";
      if (!res.ok) errors.push(res.error);
    } else if (s.email_enabled === false && trigger === "cron") {
      emailStatus = "disabled";
    } else if (s.email_enabled === false && body.sendEmail !== true) {
      emailStatus = "disabled";
    } else {
      recipients = buildRecipients(data.techs, techNotes, s.distribution_emails || [], mode);
      const res = await sendEmail(recipients, subject, html, text);
      emailStatus = res.ok ? "sent to " + recipients.length + " recipient(s)" : "error";
      if (!res.ok) errors.push(res.error);
    }

    let smsStatus = "disabled";
    const smsResults = [];
    if (!body.testEmail && s.sms_enabled) {
      const twilioReady = Deno.env.get("TWILIO_ACCOUNT_SID") && Deno.env.get("TWILIO_AUTH_TOKEN") && Deno.env.get("TWILIO_FROM_NUMBER");
      if (!twilioReady) {
        smsStatus = "not configured";
        errors.push("SMS is enabled in Settings but Twilio secrets (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER) are not set.");
      } else {
        let sent = 0;
        for (const t of techNotes) {
          const to = toE164(t.phone);
          if (!to) { smsResults.push({ name: t.name, status: "no state phone" }); continue; }
          const res = await sendSms(to, t.smsText);
          if (res.ok) sent++; else errors.push(t.name + ": " + res.error);
          smsResults.push({ name: t.name, to, status: res.ok ? "sent" : "error" });
        }
        smsStatus = "sent " + sent + " of " + techNotes.length;
      }
    }

    const hasOrders = data.orders.length > 0 || data.rows.length > 0;
    const status = errors.length ? (emailStatus.startsWith("sent") ? "partial" : "error") : "ok";
    const details = { now: now.label, mode, smsResults, scheduleHasData: hasOrders, subject };
    await db.from("dispatch_logs").insert({
      trigger, schedule_date: scheduleDate, status, email_status: emailStatus, sms_status: smsStatus,
      recipients, error: errors.join(" | "), details, triggered_by: userId
    });
    return json({ ok: status !== "error", status, trigger, scheduleDate, formattedDate: snap.formattedDate, recipients, emailStatus, smsStatus, errors, scheduleHasData: hasOrders });
  } catch (err) {
    await db.from("dispatch_logs").insert({ trigger, schedule_date: scheduleDate, status: "error", error: String(err.message || err), triggered_by: userId });
    return json({ ok: false, error: String(err.message || err) }, 500);
  }
});
