// inbound-email — receives forwarded DMF-16 emails and imports the Excel attachments.
// Supports Postmark Inbound, Resend Inbound, SendGrid Inbound Parse, Mailgun routes,
// and Power Automate / generic JSON or multipart posts.
// Protected by the INBOUND_WEBHOOK_SECRET secret.
// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";
import Parser from "../_shared/dmf16-parser.ts";
import { applyWorkbookToDb } from "../_shared/schedule-apply.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a || ""));
  const y = new TextEncoder().encode(String(b || ""));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function isAuthorized(req, url) {
  const secret = Deno.env.get("INBOUND_WEBHOOK_SECRET") || "";
  if (!secret) return false;
  const header = req.headers.get("x-webhook-secret") || "";
  const query = url.searchParams.get("token") || url.searchParams.get("secret") || "";
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  // Basic auth (useful for providers that only support URL credentials)
  let basic = "";
  if (auth.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = atob(auth.slice(6).trim());
      basic = decoded.includes(":") ? decoded.split(":").slice(1).join(":") : decoded;
    } catch (_) { /* ignore */ }
  }
  return [header, query, bearer, basic].some((v) => v && safeEqual(v, secret));
}

function b64ToBytes(b64) {
  const clean = String(b64 || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isExcelName(name) {
  return /\.(xlsx|xlsm|xls)$/i.test(String(name || "").trim());
}

function extractEmails(text) {
  const m = String(text || "").match(/[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  return m.map((e) => e.toLowerCase());
}

function pickAttachmentBytes(a) {
  const c = a.Content ?? a.content ?? a.contentBytes ?? a.ContentBytes ?? a.data ?? a.base64;
  if (typeof c === "string") return b64ToBytes(c);
  if (c instanceof Uint8Array) return c;
  return null;
}

function attachmentName(a) {
  return a.Name || a.name || a.filename || a.fileName || a.FileName || "";
}

/**
 * Normalize the many inbound formats into { senders: string[], subject, attachments: [{name, bytes}] }
 */
async function parseInboundRequest(req) {
  const ct = (req.headers.get("content-type") || "").toLowerCase();
  const out = { senders: [], subject: "", attachments: [], provider: "generic", emailId: null };

  if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) {
    const form = await req.formData();
    const fields = {};
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") fields[k] = v;
    }
    out.provider = fields["attachment-info"] ? "sendgrid" : (fields["body-mime"] || fields["Message-Id"] || fields["recipient"] ? "mailgun" : "multipart");
    for (const key of ["from", "From", "sender", "Sender", "envelope", "To", "to", "recipient"]) {
      if (fields[key]) out.senders.push(...extractEmails(fields[key]));
    }
    if (fields["headers"]) out.senders.push(...extractEmails((String(fields["headers"]).match(/^(From|Sender|X-Original-From|Reply-To):.*$/gim) || []).join(" ")));
    out.subject = fields.subject || fields.Subject || "";
    for (const [, v] of form.entries()) {
      if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
        const name = v.name || "";
        if (isExcelName(name)) out.attachments.push({ name, bytes: new Uint8Array(await v.arrayBuffer()) });
      }
    }
    return out;
  }

  const text = await req.text();
  let body;
  try { body = JSON.parse(text); } catch (_) { throw new Error("Request body is not valid JSON or form data."); }

  // Resend wraps the event: { type: "email.received", data: {...} }
  const data = body && body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : body;
  if (body && typeof body.type === "string" && body.type.startsWith("email.")) out.provider = "resend";
  else if (Array.isArray(body.Attachments) || body.FromFull) out.provider = "postmark";
  else if (body.attachments) out.provider = "powerautomate/generic";

  const senderFields = [data.from, data.From, data.sender, data.Sender, data.envelope && data.envelope.from,
    data.FromFull && data.FromFull.Email, data.OriginalRecipient, body.from, body.sender];
  if (Array.isArray(data.headers)) {
    for (const h of data.headers) {
      const n = String(h.Name || h.name || "").toLowerCase();
      if (["from", "sender", "x-original-from", "reply-to"].includes(n)) senderFields.push(h.Value || h.value);
    }
  }
  for (const f of senderFields) {
    if (!f) continue;
    if (typeof f === "object") out.senders.push(...extractEmails(f.email || f.Email || f.address || JSON.stringify(f)));
    else out.senders.push(...extractEmails(f));
  }
  out.subject = data.subject || data.Subject || body.subject || "";

  const lists = [data.attachments, data.Attachments, body.Attachments, body.attachments].filter(Array.isArray);
  const seen = new Set();
  for (const list of lists) {
    for (const a of list) {
      const name = attachmentName(a);
      if (!isExcelName(name) || seen.has(name)) continue;
      const bytes = pickAttachmentBytes(a);
      if (bytes) {
        out.attachments.push({ name, bytes });
        seen.add(name);
      } else if (a.download_url || a.url || a.id) {
        out.attachments.push({ name, bytes: null, ref: a });
        seen.add(name);
      }
    }
  }
  out.emailId = data.email_id || data.id || null;
  return out;
}

/** Some providers only send an attachment id or download link; fetch the bytes when possible. */
async function resolveMissingAttachments(parsed) {
  const key = Deno.env.get("RESEND_API_KEY");
  for (const a of parsed.attachments) {
    if (a.bytes) continue;
    try {
      let url = a.ref && (a.ref.download_url || a.ref.url);
      if (!url && key && parsed.emailId && a.ref && a.ref.id) {
        const r = await fetch("https://api.resend.com/emails/receiving/" + parsed.emailId + "/attachments/" + a.ref.id, {
          headers: { Authorization: "Bearer " + key }
        });
        if (r.ok) {
          const j = await r.json();
          url = j.download_url || j.url;
          if (j.content) { a.bytes = b64ToBytes(j.content); continue; }
        }
      }
      if (url) {
        const r = await fetch(url);
        if (r.ok) a.bytes = new Uint8Array(await r.arrayBuffer());
      }
    } catch (_) { /* leave unresolved */ }
  }
  parsed.attachments = parsed.attachments.filter((a) => a.bytes);
}

function senderAllowed(allowed, senders) {
  if (!Array.isArray(allowed) || allowed.length === 0) return true;
  const rules = allowed.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean);
  return senders.some((s) => rules.some((rule) => {
    if (rule.startsWith("@")) return s.endsWith(rule);
    if (rule.startsWith("*@")) return s.endsWith(rule.slice(1));
    return s === rule;
  }));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const url = new URL(req.url);
  if (!isAuthorized(req, url)) return json({ error: "Unauthorized" }, 401);

  const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false }
  });

  let inbound;
  try {
    inbound = await parseInboundRequest(req);
    await resolveMissingAttachments(inbound);
  } catch (err) {
    await db.from("import_logs").insert({ source: "email", status: "error", message: "Could not read inbound email: " + (err.message || err) });
    return json({ error: String(err.message || err) }, 400);
  }

  const senders = Array.from(new Set(inbound.senders));
  const senderLabel = senders.join(", ");

  const { data: settings } = await db.from("app_settings").select("allowed_forwarders").eq("id", "default").maybeSingle();
  const allowed = settings && Array.isArray(settings.allowed_forwarders) ? settings.allowed_forwarders : [];
  if (!senderAllowed(allowed, senders)) {
    await db.from("import_logs").insert({
      source: "email", status: "skipped", sender_email: senderLabel, message: "Sender is not on the Allowed Forwarder / Sender list in Settings."
    });
    // 200 so the provider does not keep retrying.
    return json({ ok: true, skipped: true, reason: "sender not allowed" });
  }

  if (!inbound.attachments.length) {
    await db.from("import_logs").insert({
      source: "email", status: "skipped", sender_email: senderLabel, message: "No .xlsx/.xls attachments found. Subject: " + (inbound.subject || "")
    });
    return json({ ok: true, imported: 0, reason: "no excel attachments" });
  }

  const results = [];
  for (const att of inbound.attachments) {
    try {
      const parsed = Parser.parseWorkbook(XLSX, att.bytes, att.name);
      if (!parsed.tabs.some((t) => t.isDmf16)) throw new Error("Not a DMF-16 form (no order table header found).");
      const res = await applyWorkbookToDb(db, parsed, att.name);
      const msg = "Imported " + res.ordersImported + " orders from " + res.tabsImported + " tab(s)" +
        (res.autoCreated.length ? "; auto-created plant(s): " + res.autoCreated.join(", ") : "");
      await db.from("import_logs").insert({
        source: "email",
        file_name: att.name,
        sender_email: senderLabel,
        target_date: res.targetDates[0] || null,
        order_count: res.ordersImported,
        tabs_imported: res.tabsImported,
        status: "ok",
        message: msg,
        details: { provider: inbound.provider, subject: inbound.subject, dates: res.targetDates, autoCreated: res.autoCreated }
      });
      results.push({ file: att.name, ok: true, ...res });
    } catch (err) {
      await db.from("import_logs").insert({
        source: "email", file_name: att.name, sender_email: senderLabel, status: "error", message: String(err.message || err)
      });
      results.push({ file: att.name, ok: false, error: String(err.message || err) });
    }
  }
  return json({ ok: results.every((r) => r.ok), results });
});
