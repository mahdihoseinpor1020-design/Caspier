-- OPTIONAL — hourly housekeeping inside the database (needs the pg_cron extension, available on Supabase).
-- You do NOT need this: the Worker already clears expired data now and then while people use the app.
-- Use it if you want it to happen on a fixed schedule even when nobody is using the app.
-- Supabase: Dashboard -> Database -> Extensions -> enable "pg_cron", then paste this file in the SQL Editor and Run.
create extension if not exists pg_cron;
do $$
begin
  if exists (select 1 from cron.job where jobname = 'caspier-purge') then perform cron.unschedule('caspier-purge'); end if;
  perform cron.schedule('caspier-purge', '17 * * * *', $job$ select public.purge_expired('{}'::jsonb) $job$);
end $$;
-- To remove:  select cron.unschedule('caspier-purge');
