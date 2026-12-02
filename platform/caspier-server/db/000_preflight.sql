-- ============================================================================
-- 000 — preflight for installing the learning platform NEXT TO the live Caspier bot (same Supabase project).
-- Read-only checks. Nothing is created, renamed or dropped here.
--  * Stops (with a clear message) if a table with one of the platform's names already exists but is NOT the platform's
--    table — so the later "create table if not exists" lines can never silently attach to someone else's table.
--  * Only warns if the live bot's table (casper_members) is missing: the platform still installs, but nobody can enter
--    it until the bot's schema (cloudflare_workers/RUN_THIS_IN_SUPABASE.sql) exists in the same database.
-- ============================================================================
do $$
declare
  chk text[][] := array[
    array['users','phone_hash'], array['sessions','token_hash'], array['otp_challenges','code_hash'], array['rate_counters','bucket'],
    array['ai_cache','answer'], array['sync_blobs','version'], array['audit_events','event'], array['app_settings','value'],
    array['tg_links','tg_id'], array['tg_challenges','nonce_hash'], array['tg_updates','update_id'], array['tg_chats','turns'],
    array['panels','doc'], array['bc_jobs','status'], array['bc_targets','job_id'],
    array['casper_premium','premium_until'], array['casper_star_payments','charge_id']];
  i int;
begin
  for i in 1 .. array_length(chk, 1) loop
    if to_regclass('public.' || chk[i][1]) is not null and not exists (
         select 1 from information_schema.columns where table_schema = 'public' and table_name = chk[i][1] and column_name = chk[i][2]) then
      raise exception 'Caspier platform preflight: a table public.% already exists and is not the platform''s table (no column %). Nothing was changed. Rename that table first or ask for help.', chk[i][1], chk[i][2];
    end if;
  end loop;
  if to_regclass('public.casper_members') is null then
    raise notice 'Caspier platform preflight: public.casper_members was not found. The platform installs, but only members admitted in the live bot can enter, so run the bot schema in this same database.';
  end if;
end $$;
