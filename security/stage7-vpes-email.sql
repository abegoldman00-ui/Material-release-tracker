-- ════════════════════════════════════════════════════════════════════════════
--  ULETrack — STAGE 7: a separate VPES email for logins that use both sides
--  Run after Stage 6. Running it again sets these two addresses back.
--  VPES emails go to the VPES address, ULE emails to the ULE one. If the VPES
--  address is blank, both sides use the ULE one. Change them any time in
--  Admin → Team → (your name).
-- ════════════════════════════════════════════════════════════════════════════
alter table public.users add column if not exists email_vpes text;

update public.users
   set email = 'amgoldman@ulegroup.com', email_vpes = 'abe@vpes.net'
 where lower(username) = 'amgold' and side = 'both';

notify pgrst, 'reload schema';

select 'Stage 7 installed' as status, username, email as ule_email, email_vpes as vpes_email
  from public.users where side = 'both';
