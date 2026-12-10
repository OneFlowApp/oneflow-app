-- The desk couldn't load passes: only directors and management were allowed to add a pass
-- (user_credits). The Longkloof desk login is front desk, so "Assign package" failed with
-- "Could not assign package to any selected member" (Lebone Sebolai, 10 Dec 17:30).
-- Front desk may now ADD passes. Changing or deleting passes stays directors and management only.

drop policy if exists user_credits_insert_admin on public.user_credits;
create policy user_credits_insert_admin on public.user_credits
  for insert
  to authenticated
  with check (public.has_any_role(array['director', 'management', 'front_desk']));

-- Check 1: should show director, management, front_desk.
select 'pass rule' as what, policyname as name, cmd as detail_1, with_check as detail_2
from pg_policies
where schemaname = 'public' and tablename = 'user_credits' and policyname = 'user_credits_insert_admin'
union all
-- Check 2: Ronell Robertson's invites and errors in the last 2 days (for the invite problem).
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
