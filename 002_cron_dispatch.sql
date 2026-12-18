-- =====================================================================
-- Concrete Section Daily Schedule — 5:00 PM weekday auto-dispatch timer
--
-- HOW IT WORKS
--   pg_cron calls the daily-dispatch Edge Function every 15 minutes,
--   Monday–Friday (UTC clock). The Edge Function itself checks the current
--   time in America/New_York (handles EST/EDT daylight saving automatically)
--   and only sends when:
--     * "Auto-send" is turned ON in Settings -> Email & Notification Settings
--     * the Eastern time is at or after the send time set in Settings (default 17:00)
--     * it has not already auto-sent today (app_settings.last_auto_dispatch_on)
--   So changing the send time in the app never requires editing this SQL.
--
-- BEFORE RUNNING
--   1. Database -> Extensions: enable "pg_cron" and "pg_net".
--   2. Replace YOUR-PROJECT-REF below with your Supabase project ref
--      (the part before .supabase.co in your Project URL).
--   3. Store the cron secret in Vault (same value you set as the
--      CRON_SECRET Edge Function secret), by running:
--        select vault.create_secret('paste-a-long-random-secret-here', 'concrete_cron_secret');
--   4. Then run this file.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove an older copy of the job if this file is re-run.
do $$
begin
  perform cron.unschedule('concrete-daily-dispatch');
exception when others then
  null;
end $$;

select cron.schedule(
  'concrete-daily-dispatch',
  '*/15 * * * 1-5',
  $job$
  select net.http_post(
    url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/daily-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', coalesce(
        (select decrypted_secret from vault.decrypted_secrets where name = 'concrete_cron_secret' limit 1),
        ''
      )
    ),
    body := '{"trigger":"cron"}'::jsonb,
    timeout_milliseconds := 30000
  );
  $job$
);

-- Check the job exists:
--   select jobid, schedule, jobname, active from cron.job;
-- See recent runs:
--   select * from cron.job_run_details order by start_time desc limit 20;
-- Turn the timer off completely:
--   select cron.unschedule('concrete-daily-dispatch');
