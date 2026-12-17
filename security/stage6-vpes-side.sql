-- ════════════════════════════════════════════════════════════════════════════
--  ULETrack — STAGE 6: the VPES side
--  Run after Stages 1, 3, 4 and 5, AFTER the updated "notify" function is
--  deployed. Safe to run again.
--
--  ►► BEFORE YOU RUN: change YOUR-USERNAME on the line marked ◄◄ below to the
--     ULETrack username you sign in with. Nothing is installed until you do.
--
--  What this does:
--   • Every job and every login belongs to a side: 'ule' or 'vpes'.
--     Everything that exists today is 'ule'. A login marked 'both' can use
--     either page (that's you).
--   • Each sign-in is tied to one side, depending on which page was used.
--     uletrack.com = ULE, uletrack.com/vpes = VPES.
--   • Adds a wall on top of the existing rules: a sign-in on one side can't
--     read, add, change or remove anything on the other. The wall rules are
--     "restrictive", so they apply no matter what the other rules allow.
--   • Lets a 'both' login switch sides with one click.
--   • Lets an admin create logins (used by the VPES page; no self sign-up).
--
--  Existing ULE sign-ins, jobs, passwords and rules keep working as they are.
--  Undo: stage6-UNDO.sql
--  Note: if you ever re-run Stage 1 or 3, run this file again afterwards.
-- ════════════════════════════════════════════════════════════════════════════
begin;

select set_config('vpes.first_admin', 'YOUR-USERNAME', true);   -- ◄◄ change this

do $$
declare v_name text := current_setting('vpes.first_admin'); n int;
begin
  if to_regclass('public.notify_outbox') is null then
    raise exception 'Stages 1–5 need to be installed first.';
  end if;
  if v_name = 'YOUR-' || 'USERNAME' then
    raise exception 'Nothing was installed. Change YOUR-USERNAME near the top to your ULETrack username, then run again.';
  end if;
  select count(*) into n from public.users where lower(username) = lower(trim(v_name)) and role = 'admin';
  if n <> 1 then
    raise exception 'Nothing was installed. "%" is not the username of exactly one ULETrack admin.', v_name;
  end if;
end $$;

-- 1) Which side things belong to ─────────────────────────────────────────────
alter table public.users        add column if not exists side text not null default 'ule';
alter table public.jobs         add column if not exists side text not null default 'ule';
alter table public.app_sessions add column if not exists side text not null default 'ule';
do $$ begin
  alter table public.users add constraint users_side_chk check (side in ('ule','vpes','both'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.jobs add constraint jobs_side_chk check (side in ('ule','vpes'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.app_sessions add constraint app_sessions_side_chk check (side in ('ule','vpes'));
exception when duplicate_object then null; end $$;
create index if not exists jobs_side_idx on public.jobs(side);

update public.users set side = 'both'
 where lower(username) = lower(trim(current_setting('vpes.first_admin'))) and role = 'admin';

-- 2) Which side is this sign-in on? ──────────────────────────────────────────
-- Null (= sees nothing) if signed out, expired, or the login isn't on that side.
create or replace function public.app_side()
returns text language sql stable security definer set search_path = public as $$
  select s.side from public.app_sessions s
    join public.users u on u.id = s.user_id
   where s.token = public.app_session_token() and s.expires_at > now()
     and u.side in (s.side, 'both')
$$;
create or replace function public.app_is_both()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select u.side = 'both' from public.users u where u.id = public.app_uid()), false)
$$;
-- Jobs this sign-in may see: staff = every job on their side, customers = assigned ones on their side
create or replace function public.app_side_jobs()
returns setof text language sql stable security definer set search_path = public as $$
  select j.id from public.jobs j
   where j.side = public.app_side()
     and (public.app_is_staff() or exists (
          select 1 from public.job_assignments a where a.job_id = j.id and a.user_id = public.app_uid()))
$$;
-- Logins that can be given a job on this side (staff only)
create or replace function public.app_side_users()
returns setof uuid language sql stable security definer set search_path = public as $$
  select u.id from public.users u
   where public.app_is_staff() and u.side in (public.app_side(), 'both')
$$;

-- 3) Stamps the side on new jobs; nothing can be moved across from a browser ──
create or replace function public.app_job_side()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.app_uid() is null then return new; end if;      -- SQL Editor
  if tg_op = 'INSERT' then new.side := public.app_side(); else new.side := old.side; end if;
  return new;
end $$;
drop trigger if exists trg_job_side on public.jobs;
create trigger trg_job_side before insert or update on public.jobs
  for each row execute function public.app_job_side();

create or replace function public.app_user_side()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.side is distinct from old.side and public.app_uid() is not null then
    raise exception 'A login''s side can only be changed in the database.';
  end if;
  return new;
end $$;
drop trigger if exists trg_user_side on public.users;
create trigger trg_user_side before update on public.users
  for each row execute function public.app_user_side();

-- 4) The wall (restrictive = applied on top of every other rule) ─────────────
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies
            where schemaname = 'public' and policyname like 'side\_%' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

create policy "side_jobs"     on public.jobs             as restrictive for all
  using (side = (select public.app_side())) with check (side = (select public.app_side()));
create policy "side_items"    on public.job_items        as restrictive for all
  using (job_id in (select public.app_side_jobs())) with check (job_id in (select public.app_side_jobs()));
create policy "side_releases" on public.releases         as restrictive for all
  using (job_id in (select public.app_side_jobs())) with check (job_id in (select public.app_side_jobs()));
create policy "side_requests" on public.release_requests as restrictive for all
  using (job_id in (select public.app_side_jobs())) with check (job_id in (select public.app_side_jobs()));
create policy "side_activity" on public.activity         as restrictive for all
  using (job_id in (select public.app_side_jobs())) with check (job_id in (select public.app_side_jobs()));
create policy "side_assign"   on public.job_assignments  as restrictive for all
  using (job_id in (select public.app_side_jobs()))
  with check (job_id in (select public.app_side_jobs()) and user_id in (select public.app_side_users()));
create policy "side_users"    on public.users            as restrictive for select
  using (side in ((select public.app_side()), 'both'));
-- A 'both' login can only be changed or removed by another 'both' login, so a
-- one-side admin can't use it to get across.
create policy "side_users_upd" on public.users           as restrictive for update
  using (side = (select public.app_side()) or (side = 'both' and (select public.app_is_both())))
  with check (side = (select public.app_side()) or (side = 'both' and (select public.app_is_both())));
create policy "side_users_del" on public.users           as restrictive for delete
  using (side = (select public.app_side()) or (side = 'both' and (select public.app_is_both())));
-- Invite links and self sign-up stay ULE-only
create policy "side_invites"  on public.invites          as restrictive for all
  using ((select public.app_side()) = 'ule') with check ((select public.app_side()) = 'ule');

-- 5) Signing in ──────────────────────────────────────────────────────────────
-- Same password check as Stage 1, plus: the login has to belong to that side.
create or replace function public.app_login_side(p_username text, p_password text, p_side text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  u    public.users;
  cred public.app_credentials;
  ok   boolean := false;
  leg  text;
  res  json;
begin
  select * into u from public.users
   where lower(username) = lower(trim(p_username))
   order by created_at limit 1;
  if u.id is null or p_password is null then perform pg_sleep(0.4); return null; end if;

  select * into cred from public.app_credentials where user_id = u.id;
  if cred.pw_hash is not null then
    ok := cred.pw_hash = extensions.crypt(lower(p_password), cred.pw_hash);
  else
    leg := coalesce(u.password_hash, cred.legacy_hash);
    ok  := leg is not null and leg in (public.app_legacy_hash(lower(p_password)),
                                       public.app_legacy_hash(p_password));
    if ok then
      insert into public.app_credentials(user_id, pw_hash, legacy_hash, updated_at)
        values (u.id, extensions.crypt(lower(p_password), extensions.gen_salt('bf', 10)), leg, now())
      on conflict (user_id) do update
        set pw_hash = excluded.pw_hash, legacy_hash = excluded.legacy_hash, updated_at = now();
    end if;
  end if;

  -- Wrong side looks the same as a wrong password, so neither page reveals
  -- who has a login on the other.
  if not coalesce(ok, false) or u.side not in (p_side, 'both') then perform pg_sleep(0.4); return null; end if;

  res := public.app_new_session(u.id);
  update public.app_sessions set side = p_side where token = res ->> 'token';
  return res;
end $$;
revoke execute on function public.app_login_side(text, text, text) from public, anon, authenticated;

create or replace function public.app_login(p_username text, p_password text)
returns json language sql security definer set search_path = public as $$
  select public.app_login_side(p_username, p_password, 'ule')
$$;
create or replace function public.app_login_vpes(p_username text, p_password text)
returns json language sql security definer set search_path = public as $$
  select public.app_login_side(p_username, p_password, 'vpes')
$$;
grant execute on function public.app_login(text, text), public.app_login_vpes(text, text) to anon, authenticated;

-- The ULE | VPES switch: a 'both' login that's signed in on one side gets a
-- sign-in for the other without typing the password again.
create or replace function public.app_switch_side(p_side text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := public.app_uid(); res json;
begin
  if me is null or public.app_side() is null or not public.app_is_both() then
    raise exception 'This login can''t switch sides.';
  end if;
  if p_side is null or p_side not in ('ule','vpes') then raise exception 'Unknown side.'; end if;
  res := public.app_new_session(me);
  update public.app_sessions set side = p_side where token = res ->> 'token';
  return res;
end $$;
grant execute on function public.app_switch_side(text) to anon, authenticated;

-- Who am I? Same as Stage 1, plus the side and whether to show the switch
create or replace function public.app_whoami()
returns json language plpgsql stable security definer set search_path = public as $$
declare
  tok text := public.app_session_token();
  u   public.users;
begin
  if tok is null then return json_build_object('ok', false, 'reason', 'no_token'); end if;
  select * into u from public.users where id = public.app_uid();
  if u.id is null or public.app_side() is null then return json_build_object('ok', false, 'reason', 'invalid'); end if;
  return json_build_object('ok', true, 'id', u.id, 'username', u.username, 'role', u.role,
                           'side', public.app_side(), 'can_switch', u.side = 'both');
end $$;

-- 6) Admins create logins on their own side ──────────────────────────────────
create or replace function public.app_admin_create_user(p_username text, p_password text,
                                                        p_role text default 'customer',
                                                        p_email text default null,
                                                        p_company text default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare uname text := trim(coalesce(p_username, '')); new_id uuid;
begin
  if not public.app_is_admin() or public.app_side() is null then raise exception 'Only admins can create logins.'; end if;
  if length(uname) < 2 then raise exception 'Choose a username.'; end if;
  if p_password is null or length(p_password) < 6 then raise exception 'Password must be at least 6 characters.'; end if;
  if p_role is null or p_role not in ('admin','pm','coordinator','customer') then raise exception 'Choose a role.'; end if;
  if exists (select 1 from public.users where lower(username) = lower(uname)) then raise exception 'That username is taken. Try another.'; end if;
  insert into public.users(username, email, company, role, password_hash, side)
    values (uname, nullif(trim(p_email), ''), nullif(trim(p_company), ''), p_role, null, public.app_side())
    returning id into new_id;
  insert into public.app_credentials(user_id, pw_hash)
    values (new_id, extensions.crypt(lower(p_password), extensions.gen_salt('bf', 10)));
  return new_id;
end $$;
grant execute on function public.app_admin_create_user(text, text, text, text, text) to anon, authenticated;

-- Password resets stay on the admin's own side ('both' logins: only by a 'both' login)
create or replace function public.app_admin_set_password(p_user uuid, p_password text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare t_side text;
begin
  if not public.app_is_admin() then raise exception 'Only admins can reset passwords.'; end if;
  select side into t_side from public.users where id = p_user;
  if t_side is null or public.app_side() is null
     or not (t_side = public.app_side() or (t_side = 'both' and public.app_is_both())) then
    raise exception 'You can''t reset this login''s password.';
  end if;
  if p_password is null or length(p_password) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;
  insert into public.app_credentials(user_id, pw_hash, legacy_hash, updated_at)
    values (p_user, extensions.crypt(lower(p_password), extensions.gen_salt('bf', 10)),
            public.app_legacy_hash(lower(p_password)), now())
  on conflict (user_id) do update
    set pw_hash = excluded.pw_hash, legacy_hash = excluded.legacy_hash, updated_at = now();
  update public.users set password_hash = null where id = p_user;
  delete from public.app_sessions where user_id = p_user and token is distinct from public.app_session_token();
end $$;

-- 7) Test email carries the right logo ───────────────────────────────────────
create or replace function public.app_notify_test(p_to text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not public.app_is_admin() or public.app_side() is null then raise exception 'Admins only'; end if;
  perform public.app_notify_call(jsonb_build_object('mode','test','to',p_to,'side',public.app_side()));
  return 'queued';
end $$;

commit;

-- Confirmation
select 'Stage 6 installed' as status,
       (select count(*) from pg_policies where schemaname='public' and policyname like 'side\_%' and permissive='RESTRICTIVE') as wall_rules,
       (select count(*) from public.jobs  where side='ule')  as ule_jobs,
       (select count(*) from public.jobs  where side='vpes') as vpes_jobs,
       (select string_agg(username, ', ') from public.users where side='both') as can_use_both;
