-- Sales targets (31 Dec, follow-up):
-- 1. Clearer names for the five contact groups.
-- 2. sales_target_group_sizes(): how many people are in each group right now, so directors can
--    set realistic targets. Directors only.

update public.sales_target_groups set label = case group_key
    when 'drop_in_clients' then 'Drop-in clients to move onto a package'
    when 'never_came' then 'Signed up but never booked'
    when 'stopped_coming' then 'Stopped coming (no visit in 30+ days)'
    when 'new_signups' then 'New sign-ups this month'
    when 'members_friends' then 'Friends of members'
    else label end;

create or replace function public.sales_target_group_sizes()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  if not public.has_any_role(array['director']) then
    raise exception 'Directors only';
  end if;

  with members as (
    select p.id, p.created_at from public.profiles p
    where coalesce(p.onboarding_complete, false) and not public.is_staff_profile(p.id)
  ),
  active_pkg as (
    -- On a paid pass right now (not a comp / free first class / staff pass).
    select distinct uc.profile_id from public.user_credits uc
    where uc.refunded_at is null
      and (uc.expires_at is null or uc.expires_at > now())
      and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0)
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment')
      and coalesce(uc.category::text, '') not in ('complimentary', 'staff', 'cafe', 'mat_towel')
      and coalesce(uc.credits_total, 0) <> 1
  ),
  last_visit as (
    select b.profile_id, max(c.starts_at) as last_at
    from public.bookings b join public.classes c on c.id = b.class_id
    where b.status::text = 'attended'
    group by b.profile_id
  ),
  drop_in as (
    -- Bought a single class (drop in) in the last 60 days.
    select distinct uc.profile_id from public.user_credits uc
    where uc.refunded_at is null
      and coalesce(uc.credits_total, 0) = 1
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment', 'manual_green_point')
      and coalesce(uc.purchased_at, uc.created_at) >= now() - interval '60 days'
    union
    select distinct b.profile_id from public.bookings b
    where b.paid_amount_zar > 0 and b.paid_at >= now() - interval '60 days'
      and coalesce(b.paid_where, '') not ilike 'Pass loaded%'
      and coalesce(b.paid_where, '') not ilike '%waterkant%'
  ),
  ever_pass as (
    select distinct uc.profile_id from public.user_credits uc
    where coalesce(uc.yoco_payment_id, '') <> 'welcome_comp'
  ),
  friends as (
    select distinct ci.invitee_id as profile_id from public.class_invites ci
    where ci.created_at >= date_trunc('month', now() at time zone 'Africa/Johannesburg') - interval '1 month'
      and ci.status not in ('declined', 'cancelled')
  )
  select jsonb_build_object(
    'drop_in_clients', (select count(*) from members m join drop_in d on d.profile_id = m.id
                        where m.id not in (select profile_id from active_pkg)),
    'never_came', (select count(*) from members m
                   where m.id not in (select profile_id from last_visit)
                     and m.id not in (select profile_id from ever_pass)),
    'stopped_coming', (select count(*) from members m join last_visit lv on lv.profile_id = m.id
                       where lv.last_at < now() - interval '30 days'
                         and m.id not in (select profile_id from active_pkg)),
    'new_signups', (select count(*) from members m
                    where (m.created_at at time zone 'Africa/Johannesburg') >=
                          date_trunc('month', now() at time zone 'Africa/Johannesburg') - interval '1 month'
                      and (m.created_at at time zone 'Africa/Johannesburg') <
                          date_trunc('month', now() at time zone 'Africa/Johannesburg')),
    'members_friends', (select count(*) from friends f
                        where f.profile_id not in (select profile_id from active_pkg))
  ) into v;
  return v;
end;
$$;

revoke all on function public.sales_target_group_sizes() from public, anon;
grant execute on function public.sales_target_group_sizes() to authenticated;

-- Check
select label, target from public.sales_target_groups where month = date '2027-01-01' order by sort;
