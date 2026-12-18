import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import * as XLSX from "../../web/node_modules/xlsx/xlsx.mjs";
import Parser from "../../supabase/functions/_shared/dmf16-parser.ts";
import { applyWorkbookToDb } from "../../supabase/functions/_shared/schedule-apply.ts";
import { fakeClient } from "./fake-supabase.mjs";
import { buildSnapshot, buildScheduleText, buildTechNotifications } from "../../supabase/functions/_shared/format-schedule.ts";

const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$ select null::uuid $$; create publication supabase_realtime;`);
await db.exec(fs.readFileSync("../../supabase/migrations/001_initial_schema.sql", "utf8"));
const sb = fakeClient(db);
const bytes = new Uint8Array(fs.readFileSync("/workspace/concrete-app-inputs/sample-DMF-16-heritage.xlsx"));
const parsed = Parser.parseWorkbook(XLSX, bytes, "sample-DMF-16-heritage.xlsx");
let r = await applyWorkbookToDb(sb, parsed, "sample-DMF-16-heritage.xlsx");
console.log("first import:", JSON.stringify(r));
console.log((await db.query("select p.name, count(o.id)::int n from schedule_orders o join plants p on p.id=o.plant_id group by p.name, p.sort_order order by p.sort_order")).rows);

// manual edits then re-import
await db.exec(`
insert into roster_vehicles(id,label) values ('v1','Truck 12');
insert into roster_techs(id,name,default_vehicle_id,email,state_phone) values ('t1','Tech A','v1','a@example.com','302-555-0101');
update daily_schedules set comments='Keep me' where schedule_date='2026-12-17';
update schedule_plant_rows set leave_time='7:15 AM', tech_ids='["t1"]', vehicle_id='v1' where schedule_date='2026-12-17' and plant_id='plant_heritage_wilmington';
insert into schedule_orders(id,schedule_date,plant_id,kind,contractor,release_time) values ('m1','2026-12-17','plant_heritage_wilmington','manual','Manual Co','8am');
update schedule_plant_rows set hidden_order_ids = (select jsonb_agg(id) from schedule_orders where plant_id='plant_heritage_wilmington' and contractor='Jaquez Concrete') where plant_id='plant_heritage_wilmington' and schedule_date='2026-12-17';
`);
r = await applyWorkbookToDb(sb, parsed, "sample-DMF-16-heritage.xlsx");
console.log("re-import:", JSON.stringify(r));
const wil = (await db.query("select contractor, kind from schedule_orders where plant_id='plant_heritage_wilmington' order by kind, import_index")).rows;
console.log("wilmington orders after reimport:", JSON.stringify(wil));
const row = (await db.query("select leave_time, tech_ids, vehicle_id, hidden_order_ids from schedule_plant_rows where plant_id='plant_heritage_wilmington'")).rows[0];
const hiddenNames = (await db.query("select contractor from schedule_orders where id = any(select jsonb_array_elements_text($1::jsonb))", [JSON.stringify(row.hidden_order_ids)])).rows;
console.log("wilmington row:", JSON.stringify({ ...row, hiddenNames }));
console.log("comments:", (await db.query("select comments from daily_schedules")).rows);

// unknown tab auto-creates plant
const fake = JSON.parse(JSON.stringify(parsed));
fake.tabs = [{ ...parsed.tabs[2], tabName: "Newark", facility: "Atlantic Concrete", isEmpty: false }];
r = await applyWorkbookToDb(sb, fake, "atlantic.xlsx");
console.log("new tab:", JSON.stringify(r), (await db.query("select name from plants order by sort_order")).rows.map((x) => x.name).join(", "));

// snapshot text
const date = "2026-12-17";
const data = {
  plants: (await db.query("select * from plants order by sort_order")).rows,
  techs: (await db.query("select * from roster_techs")).rows,
  vehicles: (await db.query("select * from roster_vehicles")).rows,
  classRules: {},
  day: (await db.query("select * from daily_schedules")).rows[0],
  rows: (await db.query("select * from schedule_plant_rows")).rows,
  orders: (await db.query("select * from schedule_orders")).rows
};
const snap = buildSnapshot(data, date);
console.log(buildScheduleText(snap));
console.log("tech sms:", JSON.stringify(buildTechNotifications(snap)));
