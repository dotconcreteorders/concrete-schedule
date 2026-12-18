// Runs the real Edge Function handlers in Deno against a fake PostgREST/Auth HTTP server backed by PGlite.
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import http from "http";
import { spawn } from "child_process";

const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$ select null::uuid $$; create publication supabase_realtime;`);
await db.exec(fs.readFileSync("../../supabase/migrations/001_initial_schema.sql", "utf8"));

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let body = ""; for await (const c of req) body += c;
  const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (u.pathname === "/auth/v1/user") {
    const tok = (req.headers.authorization || "").replace("Bearer ", "");
    return tok === "user-jwt" ? send(200, { id: "22222222-2222-2222-2222-222222222222", email: "staff@example.com" }) : send(401, { message: "bad jwt" });
  }
  if (!u.pathname.startsWith("/rest/v1/")) return send(404, {});
  const table = u.pathname.slice("/rest/v1/".length);
  const params = [];
  const P = (v) => { params.push(v); return "$" + params.length; };
  const where = [];
  let order = "", limit = "";
  for (const [k, v] of u.searchParams) {
    if (k === "select") continue;
    if (k === "order") { order = " order by " + v.split(".")[0] + (v.includes(".desc") ? " desc" : " asc"); continue; }
    if (k === "limit") { limit = " limit " + Number(v); continue; }
    const m = v.match(/^(eq|neq|gte|is|in)\.(.*)$/s);
    if (!m) continue;
    if (m[1] === "in") { const items = m[2].replace(/^\(|\)$/g, "").split(",").filter(Boolean); where.push('"' + k + '" in (' + items.map((x) => P(x.replace(/^"|"$/g, ""))).join(",") + ")"); }
    else if (m[1] === "is") where.push('"' + k + '" is ' + (m[2] === "null" ? "null" : m[2]));
    else where.push('"' + k + '" ' + { eq: "=", neq: "<>", gte: ">=" }[m[1]] + " " + P(m[2]));
  }
  const W = where.length ? " where " + where.join(" and ") : "";
  try {
    let sql;
    if (req.method === "GET") sql = 'select * from "' + table + '"' + W + order + limit;
    else if (req.method === "POST") {
      const rows = [].concat(JSON.parse(body || "[]"));
      const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
      sql = 'insert into "' + table + '" (' + cols.map((c) => '"' + c + '"').join(",") + ") values " + rows.map((r) => "(" + cols.map((c) => (c in r ? P(typeof r[c] === "object" && r[c] !== null ? JSON.stringify(r[c]) : r[c]) : "default")).join(",") + ")").join(",");
      const prefer = req.headers.prefer || "";
      if (prefer.includes("resolution=")) {
        const conflict = u.searchParams.get("on_conflict") || "id";
        sql += prefer.includes("ignore-duplicates") ? " on conflict (" + conflict + ") do nothing" : " on conflict (" + conflict + ") do update set " + cols.filter((c) => c !== conflict).map((c) => '"' + c + '"=excluded."' + c + '"').join(",");
      }
      sql += " returning *";
    } else if (req.method === "PATCH") {
      const p = JSON.parse(body);
      sql = 'update "' + table + '" set ' + Object.keys(p).map((c) => '"' + c + '"=' + P(typeof p[c] === "object" && p[c] !== null ? JSON.stringify(p[c]) : p[c])).join(",") + W + " returning *";
    } else if (req.method === "DELETE") sql = 'delete from "' + table + '"' + W + " returning *";
    const r = await db.query(sql, params);
    const rows = r.rows.map((row) => { const o = {}; for (const [k, v] of Object.entries(row)) o[k] = v instanceof Date ? v.toISOString() : v; return o; });
    const accept = req.headers.accept || "";
    if (accept.includes("vnd.pgrst.object")) return rows.length ? send(200, rows[0]) : send(406, { message: "no rows", code: "PGRST116" });
    send(200, rows);
  } catch (e) { send(400, { message: e.message }); }
});
await new Promise((r) => server.listen(54329, r));

const env = { ...process.env, SUPABASE_URL: "http://localhost:54329", SUPABASE_SERVICE_ROLE_KEY: "service-key-test", INBOUND_WEBHOOK_SECRET: "hook-secret", CRON_SECRET: "cron-secret" };
const deno = process.env.HOME + "/.deno/bin/deno";
const procs = [];
async function start(fn) {
  const p = spawn(deno, ["run", "--allow-all", "../../supabase/functions/" + fn + "/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  procs.push(p);
  let logs = "";
  p.stdout.on("data", (d) => { logs += d; });
  p.stderr.on("data", (d) => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { await fetch("http://localhost:8000/", { method: "OPTIONS" }); return p; } catch (_) { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error("function did not start: " + logs);
}
async function stop(p) { p.kill(); await new Promise((r) => setTimeout(r, 500)); }
const results = [];
const check = (c, m) => { results.push((c ? "PASS " : "FAIL ") + m); console.log((c ? "PASS " : "FAIL ") + m); };

const xlsxB64 = fs.readFileSync("/workspace/concrete-app-inputs/sample-DMF-16-heritage.xlsx").toString("base64");
let p = await start("inbound-email");
const post = (body, headers = {}, qs = "") => fetch("http://localhost:8000/" + qs, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" || body instanceof FormData ? body : JSON.stringify(body) });

let r = await post({ From: "x@example.com" });
check(r.status === 401, "inbound rejects missing secret (status " + r.status + ")");
r = await post({ From: "x@example.com" }, { "x-webhook-secret": "wrong" });
check(r.status === 401, "inbound rejects wrong secret");

// Postmark format
r = await post({ From: "Aaron <aaron@example.com>", FromFull: { Email: "aaron@example.com" }, Subject: "DMF-16", Attachments: [{ Name: "heritage.xlsx", Content: xlsxB64, ContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }] }, { "x-webhook-secret": "hook-secret" });
let j = await r.json();
check(r.status === 200 && j.ok && j.results[0].ordersImported === 8, "Postmark JSON import: " + JSON.stringify(j).slice(0, 200));

// Power Automate format via query token, re-import
r = await post({ from: "DOT Orders <orders@example.com>", attachments: [{ name: "heritage.xlsx", contentBytes: xlsxB64 }] }, {}, "?token=hook-secret");
j = await r.json();
check(r.status === 200 && j.ok && j.results[0].ordersImported === 8, "Power Automate JSON re-import via ?token=");

// SendGrid multipart
const fd = new FormData();
fd.append("from", "Sender <sender@example.com>");
fd.append("subject", "orders");
fd.append("attachment1", new Blob([fs.readFileSync("/workspace/concrete-app-inputs/sample-DMF-16-heritage.xlsx")]), "heritage-sendgrid.xlsx");
fd.append("attachment-info", JSON.stringify({ attachment1: { filename: "heritage-sendgrid.xlsx" } }));
r = await fetch("http://localhost:8000/", { method: "POST", headers: { authorization: "Bearer hook-secret" }, body: fd });
j = await r.json();
check(r.status === 200 && j.ok && j.results[0].ordersImported === 8, "SendGrid multipart import: " + JSON.stringify(j).slice(0, 200));

// allowed forwarders filter
await db.exec(`update app_settings set allowed_forwarders='["@delaware.gov"]'`);
r = await post({ From: "outsider@example.com", Attachments: [{ Name: "h.xlsx", Content: xlsxB64 }] }, { "x-webhook-secret": "hook-secret" });
j = await r.json();
check(j.skipped === true, "sender not on allowed list is skipped");
r = await post({ From: "Someone <person@delaware.gov>", Attachments: [{ Name: "h.xlsx", Content: xlsxB64 }] }, { "x-webhook-secret": "hook-secret" });
j = await r.json();
check(j.ok && !j.skipped, "sender matching @delaware.gov domain rule is accepted");
await db.exec(`update app_settings set allowed_forwarders='[]'`);

const logs = (await db.query("select source, file_name, sender_email, target_date::text, order_count, status, message from import_logs order by imported_at")).rows;
console.log(logs);
check((await db.query("select count(*)::int n from schedule_orders")).rows[0].n === 8, "orders not duplicated by re-imports (8)");
await stop(p);

// daily-dispatch
p = await start("daily-dispatch");
r = await fetch("http://localhost:8000/", { method: "POST", body: "{}" });
check(r.status === 401, "dispatch rejects unauthenticated call");
r = await fetch("http://localhost:8000/", { method: "POST", headers: { "x-cron-secret": "cron-secret" }, body: '{"trigger":"cron"}' });
j = await r.json();
check(j.skipped === true && /turned off/.test(j.reason), "cron skips when auto-send disabled: " + j.reason);
await db.exec(`update app_settings set dispatch_enabled=true`);
r = await fetch("http://localhost:8000/", { method: "POST", headers: { "x-cron-secret": "cron-secret" }, body: '{"trigger":"cron"}' });
j = await r.json();
console.log("cron enabled result:", JSON.stringify(j));
check(j.skipped === true || j.status, "cron enabled path returns a decision");
r = await fetch("http://localhost:8000/", { method: "POST", headers: { authorization: "Bearer user-jwt" }, body: '{"date":"2026-12-17","force":true,"testEmail":"me@example.com"}' });
j = await r.json();
console.log("manual test result:", JSON.stringify(j));
check(r.status === 200 && j.status === "error" && /RESEND_API_KEY/.test(j.errors.join(" ")), "manual Send Test reports missing Resend secret instead of crashing");
console.log((await db.query("select trigger, schedule_date::text, status, email_status, error from dispatch_logs order by ran_at")).rows);
await stop(p);
server.close();
process.exit(results.some((x) => x.startsWith("FAIL")) ? 1 : 0);
