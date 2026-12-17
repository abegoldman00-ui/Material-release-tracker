-- ULETrack — undo Stage 6 (the VPES side). Emergency only.
-- uletrack.com goes back to how it worked before. VPES jobs and logins are NOT
-- deleted, but they must not end up visible on the ULE side, so this script
-- refuses to run while any exist. To remove them for good first, run:
--   delete from public.jobs  where side='vpes';
--   delete from public.users where side='vpes';
-- To only take the VPES side offline, don't use this file. Run instead:
--   revoke execute on function public.app_login_vpes(text,text) from public, anon, authenticated;
--   delete from public.app_sessions where side='vpes';
begin;
do $$ begin
  if exists (select 1 from public.jobs where side='vpes') or exists (select 1 from public.users where side='vpes') then
    raise exception 'Not undone: VPES jobs or logins still exist and would become visible to ULE. See the notes at the top of this file.';
  end if;
end $$;
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies
            where schemaname='public' and policyname like 'side\_%' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
drop trigger if exists trg_job_side  on public.jobs;
drop trigger if exists trg_user_side on public.users;
update public.users set side='ule' where side='both';
drop function if exists public.app_switch_side(text);
drop function if exists public.app_login_vpes(text,text);
drop function if exists public.app_admin_create_user(text,text,text,text,text);
delete from public.app_sessions where side='vpes';
commit;
-- The extra columns and helper functions stay; they do nothing on their own.
select 'Stage 6 undone' as status;
