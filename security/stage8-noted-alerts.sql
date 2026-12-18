-- ════════════════════════════════════════════════════════════════════════════
--  ULETrack — STAGE 8: let PMs mark home-page alerts as noted
--  Adds one column to jobs. Safe to run more than once.
--  Undo: alter table public.jobs drop column if exists noted_alerts;
-- ════════════════════════════════════════════════════════════════════════════
alter table public.jobs add column if not exists noted_alerts jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';

select 'Stage 8 installed' as status;
