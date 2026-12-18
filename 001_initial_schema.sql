-- =====================================================================
-- Concrete Section Daily Schedule — initial schema
-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run: uses IF NOT EXISTS / ON CONFLICT DO NOTHING.
-- =====================================================================

-- (gen_random_uuid() is built into Postgres 13+, no extension needed)

-- ---------- Plants (rows of the daily schedule) ----------
create table if not exists public.plants (
  id          text primary key,
  name        text not null,
  producer    text not null default '',
  phone       text not null default '',
  sort_order  integer not null default 0,
  updated_at  timestamptz not null default now()
);

-- ---------- Excel tab -> plant mappings ----------
create table if not exists public.tab_mappings (
  id          text primary key,
  facility    text not null default '',
  tab_name    text not null,
  plant_id    text not null references public.plants(id) on delete cascade,
  updated_at  timestamptz not null default now()
);
create unique index if not exists tab_mappings_fac_tab_uidx
  on public.tab_mappings (lower(trim(facility)), lower(trim(tab_name)));

-- ---------- Concrete Roster: vehicles ----------
create table if not exists public.roster_vehicles (
  id          text primary key,
  label       text not null,
  notes       text not null default '',
  active      boolean not null default true,
  sort_order  integer not null default 0,
  updated_at  timestamptz not null default now()
);

-- ---------- Concrete Roster: technicians ----------
create table if not exists public.roster_techs (
  id                  text primary key,
  name                text not null,
  default_vehicle_id  text references public.roster_vehicles(id) on delete set null,
  email               text not null default '',
  state_phone         text not null default '',
  active              boolean not null default true,
  sort_order          integer not null default 0,
  updated_at          timestamptz not null default now()
);

-- ---------- Concrete class display rules ----------
create table if not exists public.class_rules (
  concrete_class text primary key,
  rule           text not null default 'show' check (rule in ('show', 'flag', 'hide')),
  updated_at     timestamptz not null default now()
);

-- ---------- App settings (single row, id = 'default') ----------
-- Holds the editable email / forwarding / dispatch configuration.
create table if not exists public.app_settings (
  id                   text primary key default 'default' check (id = 'default'),
  source_mailbox_note  text not null default '',
  allowed_forwarders   jsonb not null default '[]'::jsonb,
  distribution_emails  jsonb not null default '[]'::jsonb,
  recipient_mode       text not null default 'all' check (recipient_mode in ('all', 'assigned')),
  dispatch_enabled     boolean not null default false,
  dispatch_time        text not null default '17:00' check (dispatch_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  dispatch_timezone    text not null default 'America/New_York',
  email_enabled        boolean not null default true,
  sms_enabled          boolean not null default false,
  last_auto_dispatch_on date,
  updated_at           timestamptz not null default now()
);

-- ---------- One row per schedule date ----------
create table if not exists public.daily_schedules (
  schedule_date date primary key,
  comments      text not null default '',
  form_notes    jsonb not null default '[]'::jsonb,
  updated_at    timestamptz not null default now(),
  updated_by    uuid default auth.uid()
);

-- ---------- Per plant row on a schedule date (manual fields) ----------
create table if not exists public.schedule_plant_rows (
  schedule_date     date not null references public.daily_schedules(schedule_date) on delete cascade,
  plant_id          text not null references public.plants(id) on delete cascade,
  leave_time        text not null default '',
  no_state_work     boolean not null default false,
  tech_ids          jsonb not null default '[]'::jsonb,
  vehicle_id        text not null default '',
  vehicle_override  boolean not null default false,
  hidden_order_ids  jsonb not null default '[]'::jsonb,
  updated_at        timestamptz not null default now(),
  primary key (schedule_date, plant_id)
);

-- ---------- Orders (imported from DMF-16 or added manually) ----------
create table if not exists public.schedule_orders (
  id                    text primary key,
  schedule_date         date not null references public.daily_schedules(schedule_date) on delete cascade,
  plant_id              text not null references public.plants(id) on delete cascade,
  kind                  text not null check (kind in ('imported', 'manual')),
  source_key            text not null default '',
  source_file           text not null default '',
  facility              text not null default '',
  tab_name              text not null default '',
  contractor            text not null default '',
  yards                 text not null default '',
  concrete_class        text not null default '',
  release_time          text not null default '',
  release_time_minutes  integer,
  location              text not null default '',
  contract_permit       text not null default '',
  mix_id                text not null default '',
  import_index          integer not null default 0,
  created_at            timestamptz not null default now()
);
create index if not exists schedule_orders_date_idx on public.schedule_orders (schedule_date, plant_id);
create index if not exists schedule_orders_source_idx on public.schedule_orders (schedule_date, plant_id, source_key);

-- ---------- Import log (web uploads, sample loads, forwarded emails) ----------
create table if not exists public.import_logs (
  id             uuid primary key default gen_random_uuid(),
  imported_at    timestamptz not null default now(),
  source         text not null default 'web',   -- web | sample | email | backup
  file_name      text not null default '',
  sender_email   text not null default '',
  target_date    date,
  order_count    integer not null default 0,
  tabs_imported  integer not null default 0,
  status         text not null default 'ok',    -- ok | skipped | error
  message        text not null default '',
  details        jsonb not null default '{}'::jsonb,
  imported_by    uuid default auth.uid()
);
create index if not exists import_logs_time_idx on public.import_logs (imported_at desc);

-- ---------- Dispatch log (5 PM auto-send, manual Send Now / Test) ----------
create table if not exists public.dispatch_logs (
  id             uuid primary key default gen_random_uuid(),
  ran_at         timestamptz not null default now(),
  trigger        text not null default 'manual',  -- cron | manual | test
  schedule_date  date,
  status         text not null default 'ok',      -- ok | partial | skipped | error
  email_status   text not null default '',
  sms_status     text not null default '',
  recipients     jsonb not null default '[]'::jsonb,
  error          text not null default '',
  details        jsonb not null default '{}'::jsonb,
  triggered_by   uuid default auth.uid()
);
create index if not exists dispatch_logs_time_idx on public.dispatch_logs (ran_at desc);

-- =====================================================================
-- Row-Level Security: only signed-in users can read/write.
-- Edge Functions use the service role key, which bypasses RLS.
-- =====================================================================
do $$
declare
  t text;
begin
  foreach t in array array[
    'plants', 'tab_mappings', 'roster_vehicles', 'roster_techs', 'class_rules',
    'app_settings', 'daily_schedules', 'schedule_plant_rows', 'schedule_orders',
    'import_logs', 'dispatch_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "authenticated_all" on public.%I', t);
    execute format(
      'create policy "authenticated_all" on public.%I for all to authenticated using (true) with check (true)',
      t
    );
  end loop;
end $$;

-- =====================================================================
-- Realtime: let signed-in users see each other's edits live.
-- =====================================================================
do $$
declare
  t text;
begin
  foreach t in array array[
    'plants', 'tab_mappings', 'roster_vehicles', 'roster_techs', 'class_rules',
    'app_settings', 'daily_schedules', 'schedule_plant_rows', 'schedule_orders',
    'import_logs', 'dispatch_logs'
  ] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then
      null;
    end;
  end loop;
end $$;

-- =====================================================================
-- Seed: the 6 Heritage tabs found in the sample DMF-16 workbook.
-- Phone numbers are intentionally blank (edit them in Settings).
-- =====================================================================
insert into public.plants (id, name, producer, phone, sort_order) values
  ('plant_heritage_wilmington', 'Heritage - Wilmington', 'Heritage Concrete', '', 0),
  ('plant_heritage_middletown', 'Heritage - Middletown', 'Heritage Concrete', '', 1),
  ('plant_heritage_dover',      'Heritage - Dover',      'Heritage Concrete', '', 2),
  ('plant_heritage_seaford',    'Heritage - Seaford',    'Heritage Concrete', '', 3),
  ('plant_heritage_lincoln',    'Heritage - Lincoln',    'Heritage Concrete', '', 4),
  ('plant_heritage_avondale',   'Heritage - Avondale',   'Heritage Concrete', '', 5)
on conflict (id) do nothing;

insert into public.tab_mappings (id, facility, tab_name, plant_id) values
  ('map_heritage_wilmington', 'Heritage Concrete', 'Wilmington', 'plant_heritage_wilmington'),
  ('map_heritage_middletown', 'Heritage Concrete', 'Middletown', 'plant_heritage_middletown'),
  ('map_heritage_dover',      'Heritage Concrete', 'Dover',      'plant_heritage_dover'),
  ('map_heritage_seaford',    'Heritage Concrete', 'Seaford',    'plant_heritage_seaford'),
  ('map_heritage_lincoln',    'Heritage Concrete', 'Lincoln',    'plant_heritage_lincoln'),
  ('map_heritage_avondale',   'Heritage Concrete', 'Avondale',   'plant_heritage_avondale')
on conflict (id) do nothing;

insert into public.app_settings (id) values ('default')
on conflict (id) do nothing;
