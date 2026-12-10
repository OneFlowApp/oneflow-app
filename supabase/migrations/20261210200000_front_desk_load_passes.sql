-- The desk couldn't load passes: only directors and management were allowed to add a pass
-- (user_credits). The Longkloof desk login is front desk, so "Assign package" failed with
-- "Could not assign package to any selected member" (Lebone Sebolai, 10 Dec 17:30).
--
-- 1. Front desk and guides may now ADD passes. Changing or deleting passes stays directors and
--    management only.
-- 2. Every pass records who loaded it (loaded_by), filled in automatically with the signed-in
--    person. Shown on Transactions as "Loaded by <name>". Online purchases (Yoco) stay blank.

alter table public.user_credits
  add column if not exists loaded_by uuid references public.profiles (id) on delete set null;
-- Default set separately, so existing passes stay blank (unknown) instead of today's user.
alter table public.user_credits alter column loaded_by set default auth.uid();

drop policy if exists user_credits_insert_admin on public.user_credits;
create policy user_credits_insert_admin on public.user_credits
  for insert
  to authenticated
  with check (public.has_any_role(array['director', 'management', 'front_desk', 'guide']));

-- Check 1: should show director, management, front_desk, guide.
select 'pass rule' as what, policyname as name, cmd as detail_1, with_check as detail_2
from pg_policies
where schemaname = 'public' and tablename = 'user_credits' and policyname = 'user_credits_insert_admin'
union all
-- Check 2: the new "loaded by" column.
select 'loaded_by column', column_name, data_type, coalesce(column_default, '')
from information_schema.columns
where table_schema = 'public' and table_name = 'user_credits' and column_name = 'loaded_by'
union all
-- Check 3: Ronell Robertson's invites and errors in the last 2 days (for the invite problem).
select 'ronell invite',
       (i.created_at at time zone 'Africa/Johannesburg')::timestamp(0)::text,
       i.status || ' / paid by her: ' || i.paid_by_inviter,
       coalesce(i.invitee_email, '')
from public.class_invites i
where i.inviter_id = 'eda84951-20a3-4e3c-8298-e8b714fc1e91' and i.created_at > now() - interval '2 days'
union all
select 'ronell error',
       (e.created_at at time zone 'Africa/Johannesburg')::timestamp(0)::text,
       coalesce(e.path, ''),
       left(e.message, 200)
from public.app_errors e
where e.profile_id = 'eda84951-20a3-4e3c-8298-e8b714fc1e91' and e.created_at > now() - interval '2 days'
order by 1, 2;
