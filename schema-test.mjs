import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
const db = new PGlite();
await db.exec(`
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
create publication supabase_realtime;
`);
const mig = "/workspace/concrete-schedule-web/supabase/migrations/";
for (const f of ["001_initial_schema.sql", "001_initial_schema.sql"]) {
  await db.exec(fs.readFileSync(mig + f, "utf8"));
  console.log("ran", f);
}
const plants = await db.query("select id, name, phone, sort_order from plants order by sort_order");
console.log("plants:", plants.rows.map((p) => p.name + "|" + JSON.stringify(p.phone)).join(", "));
console.log("mappings:", (await db.query("select count(*)::int n from tab_mappings")).rows[0].n);
console.log("settings:", JSON.stringify((await db.query("select recipient_mode, dispatch_time, dispatch_timezone, dispatch_enabled from app_settings")).rows));
const rls = await db.query("select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by relname");
console.log("RLS:", rls.rows.map((r) => r.relname + "=" + r.relrowsecurity).join(", "));
console.log("policies:", (await db.query("select count(*)::int n from pg_policies where schemaname='public'")).rows[0].n);
console.log("realtime tables:", (await db.query("select count(*)::int n from pg_publication_tables where pubname='supabase_realtime'")).rows[0].n);

// RLS behavior
await db.exec("insert into auth.users values ('11111111-1111-1111-1111-111111111111','a@example.com')");
await db.exec("set role anon");
try { await db.query("select * from plants"); console.log("anon select: ALLOWED (bad)"); } catch (e) { console.log("anon select blocked:", e.message); }
await db.exec("reset role");
await db.exec("set role authenticated; set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111'");
console.log("authenticated sees plants:", (await db.query("select count(*)::int n from plants")).rows[0].n);
await db.exec("insert into roster_vehicles(id,label) values ('v1','Truck 12')");
await db.exec("insert into roster_techs(id,name,default_vehicle_id,email,state_phone) values ('t1','Tech A','v1','a@example.com','3025550101')");
await db.exec("insert into daily_schedules(schedule_date,comments) values ('2026-12-17','hi')");
console.log("updated_by default:", JSON.stringify((await db.query("select updated_by from daily_schedules")).rows));
await db.exec("reset role");
try { await db.exec(fs.readFileSync(mig + "002_cron_dispatch.sql", "utf8")); console.log("002 ran"); } catch (e) { console.log("002 expected to fail without pg_cron/pg_net in pglite:", e.message); }
