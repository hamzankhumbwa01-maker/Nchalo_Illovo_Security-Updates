-- ═══════════════════════════════════════════════════════════════════════════
-- PEOPLE SEEN per report (one group per report: the "By" choice)
-- Run once in Supabase → SQL Editor → New query → Run.
-- Safe to run again. Existing reports are not changed: they show "not recorded".
-- ═══════════════════════════════════════════════════════════════════════════
alter table public.activity_sightings add column if not exists people_seen integer;

do $$ begin
  alter table public.activity_sightings
    add constraint activity_sightings_people_seen_check check (people_seen is null or people_seen between 1 and 1000);
exception when duplicate_object then null; end $$;

-- let the app see the new column straight away
notify pgrst, 'reload schema';
