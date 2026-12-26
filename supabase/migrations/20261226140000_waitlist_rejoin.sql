-- Waitlist: members who left a waitlist (or were promoted and then cancelled) can join it again.
-- Before, one row per member per class ever was allowed, so rejoining failed with
-- "duplicate key value violates unique constraint waitlist_entries_class_id_profile_id_key".
-- Now only one *waiting* entry per member per class.

alter table public.waitlist_entries drop constraint if exists waitlist_entries_class_id_profile_id_key;

create unique index if not exists waitlist_entries_one_waiting_per_member
  on public.waitlist_entries (class_id, profile_id)
  where status = 'waiting';

-- Check: should show the new index.
select indexname from pg_indexes
where tablename = 'waitlist_entries' and indexname = 'waitlist_entries_one_waiting_per_member';
