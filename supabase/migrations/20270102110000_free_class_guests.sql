-- Sales targets (2 Jan, part 3): a new group, First free class guests.
-- 1. Came to their free first class in the last 45 days (or this month) and has no package.
-- 2. New signups now means signed up this month and not been to a class yet: after the free
--    class they move to First free class guests, so a sale isn't counted twice.
-- 3. Stopped coming and Drop in clients leave out free class guests for the same reason.
-- 4. Added to January at the top of the list, target 0 for now (set it on Set targets).

create or replace function public._sales_target_members(p_month date)
returns table (group_key text, profile_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with b as (
    select (p_month::timestamp at time zone 'Africa/Johannesburg') as m_start,
           ((p_month + interval '1 month')::timestamp at time zone 'Africa/Johannesburg') as m_end
  ),
  -- Check each group on the 1st and again now (or at month end for a past month).
  refs as (
    select m_start as ref from b
    union
    select greatest(m_start, least(now(), m_end)) from b
  ),
  members as (
    select p.id, p.created_at from public.profiles p
    where coalesce(p.onboarding_complete, false) and not public.is_staff_profile(p.id)
  ),
  -- On a paid pass at that moment, counting only passes bought before the 1st.
  active_at as (
    select distinct r.ref, uc.profile_id
    from refs r cross join b join public.user_credits uc on true
    where uc.refunded_at is null
      and coalesce(uc.purchased_at, uc.created_at) < b.m_start
      and (uc.expires_at > r.ref
           or (uc.expires_at is null and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0)))
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment')
      and coalesce(uc.category::text, '') not in ('complimentary', 'staff', 'cafe', 'mat_towel')
      and coalesce(uc.credits_total, 0) <> 1
  ),
  last_visit_at as (
    select r.ref, bk.profile_id, max(c.starts_at) as last_at
    from refs r
    join public.classes c on c.starts_at < r.ref
    join public.bookings bk on bk.class_id = c.id and bk.status::text = 'attended'
    group by r.ref, bk.profile_id
  ),
  drop_in_at as (
    select r.ref, uc.profile_id from refs r
    join public.user_credits uc
      on coalesce(uc.purchased_at, uc.created_at) >= r.ref - interval '60 days'
     and coalesce(uc.purchased_at, uc.created_at) < r.ref
    where uc.refunded_at is null
      and coalesce(uc.credits_total, 0) = 1
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment', 'manual_green_point')
    union
    select r.ref, bk.profile_id from refs r
    join public.bookings bk on bk.paid_at >= r.ref - interval '60 days' and bk.paid_at < r.ref
    where bk.paid_amount_zar > 0
      and coalesce(bk.paid_where, '') not ilike 'Pass loaded%'
      and coalesce(bk.paid_where, '') not ilike '%waterkant%'
  ),
  ever_pass as (
    select distinct uc.profile_id from public.user_credits uc, b
    where coalesce(uc.yoco_payment_id, '') <> 'welcome_comp'
      and coalesce(uc.purchased_at, uc.created_at) < b.m_start
  ),
  -- Came to their free first class (welcome_comp) in the 45 days before the 1st, or this month.
  free_guests as (
    select distinct bk.profile_id
    from public.bookings bk
    join public.user_credits uc on uc.id = bk.credit_id and uc.yoco_payment_id = 'welcome_comp'
    join public.classes c on c.id = bk.class_id, b
    where bk.status::text = 'attended'
      and c.starts_at >= b.m_start - interval '45 days'
      and c.starts_at < least(now(), b.m_end)
  ),
  ever_visit as (
    select distinct bk.profile_id from public.bookings bk join public.classes c on c.id = bk.class_id, b
    where bk.status::text = 'attended' and c.starts_at < b.m_start
  )
  select distinct 'free_class_guests', fg.profile_id
  from free_guests fg join members m on m.id = fg.profile_id, b
  where not exists (select 1 from active_at a where a.ref = b.m_start and a.profile_id = fg.profile_id)
  union all
  select distinct 'drop_in_clients', d.profile_id
  from drop_in_at d join members m on m.id = d.profile_id
  where not exists (select 1 from active_at a where a.ref = d.ref and a.profile_id = d.profile_id)
    and d.profile_id not in (select fg.profile_id from free_guests fg)
  union all
  select 'never_came', m.id from members m, b
  where m.created_at < b.m_start
    and m.id not in (select e.profile_id from ever_visit e)
    and m.id not in (select e.profile_id from ever_pass e)
  union all
  select distinct 'stopped_coming', lv.profile_id
  from last_visit_at lv join members m on m.id = lv.profile_id
  where lv.last_at < lv.ref - interval '30 days'
    and not exists (select 1 from active_at a where a.ref = lv.ref and a.profile_id = lv.profile_id)
    and lv.profile_id not in (select fg.profile_id from free_guests fg)
  union all
  -- Signed up this month and not been to a class yet (after their free class they move group).
  select 'new_signups', m.id from members m, b
  where m.created_at >= b.m_start and m.created_at < b.m_end
    and m.id not in (select fg.profile_id from free_guests fg)
  union all
  select distinct 'members_friends', ci.invitee_id from public.class_invites ci
  join members m on m.id = ci.invitee_id, b
  where ci.created_at >= b.m_start and ci.created_at < b.m_end
    and ci.status not in ('declined', 'cancelled')
    and not exists (select 1 from active_at a where a.ref = b.m_start and a.profile_id = ci.invitee_id);
$$;

revoke all on function public._sales_target_members(date) from public, anon, authenticated;

create or replace function public.sales_target_group_summary(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb := '{}'::jsonb;
  k text;
begin
  if not public.has_any_role(array['director', 'management']) then
    raise exception 'Directors and management only';
  end if;
  foreach k in array array['free_class_guests', 'drop_in_clients', 'never_came', 'stopped_coming', 'new_signups', 'members_friends'] loop
    v := v || jsonb_build_object(k, (
      select jsonb_build_object(
        'people', count(*),
        'counted', count(*) filter (where x.counts),
        'online', count(*) filter (where x.credit_name = 'Online'))
      from public.sales_target_group_people(p_month, k) x
    ));
  end loop;
  return v;
end;
$$;

revoke all on function public.sales_target_group_summary(date) from public, anon;
grant execute on function public.sales_target_group_summary(date) to authenticated;

insert into public.sales_target_groups (month, group_key, label, target, owner_id, sort)
select m.month, 'free_class_guests', 'First free class guests', 0, null, 0
from public.sales_target_months m
where m.month >= date '2027-01-01'
on conflict (month, group_key) do nothing;

-- Check: people in each January group so far.
select g.label, count(x.profile_id) as people
from public.sales_target_groups g
left join public._sales_target_members(date '2027-01-01') x on x.group_key = g.group_key
where g.month = date '2027-01-01'
group by g.label, g.sort order by g.sort;
