-- Sales targets (2 Jan): tap a group to see the people, mark them Contacted, credit the sale.
-- 1. Short group names (the clearer explanation shows in the app under each name).
-- 2. sales_target_contacts: who contacted whom, for which month and group.
-- 3. sales_target_group_people(month, group): the people in a group on the 1st of the month
--    (new sign-ups and friends: during the month), their last visit, who contacted them,
--    and the first package they bought this month. A sale counts for the group only if a
--    staff member marked them Contacted and they bought on that day or up to 7 days after.
-- 4. sales_target_group_summary(month): people and counted sales per group.
-- Directors and management only.

update public.sales_target_groups set label = case group_key
    when 'drop_in_clients' then 'Drop in clients'
    when 'never_came' then 'Signed up, never came'
    when 'stopped_coming' then 'Stopped coming'
    when 'new_signups' then 'New signups'
    when 'members_friends' then 'Members'' friends'
    else label end;

-- Order as in the mockup: Double Flow before Wellzone 1 Month.
update public.sales_target_packages stp set sort = x.sort
from (values ('double flow', 3), ('wellzone 1 month', 4)) as x(name, sort), public.products p
where p.id = stp.product_id and lower(p.name) = x.name and stp.month = date '2027-01-01';

create table if not exists public.sales_target_contacts (
  month date not null,
  group_key text not null,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  contacted_by uuid references public.profiles (id) on delete set null,
  contacted_at timestamptz not null default now(),
  primary key (month, group_key, profile_id)
);

alter table public.sales_target_contacts enable row level security;

drop policy if exists sales_target_contacts_read on public.sales_target_contacts;
create policy sales_target_contacts_read on public.sales_target_contacts
  for select to authenticated
  using (public.has_any_role(array['director', 'management']));

drop policy if exists sales_target_contacts_insert on public.sales_target_contacts;
create policy sales_target_contacts_insert on public.sales_target_contacts
  for insert to authenticated
  with check (public.has_any_role(array['director', 'management']) and contacted_by = auth.uid());

-- Undo a mistaken tap: your own marks, or any mark for directors.
drop policy if exists sales_target_contacts_delete on public.sales_target_contacts;
create policy sales_target_contacts_delete on public.sales_target_contacts
  for delete to authenticated
  using (
    public.has_any_role(array['director'])
    or (public.has_any_role(array['management']) and contacted_by = auth.uid())
  );

-- Everyone in every group for a month, as on the 1st (new sign-ups and friends: during the month).
create or replace function public._sales_target_members(p_month date)
returns table (group_key text, profile_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  with bounds as (
    select (p_month::timestamp at time zone 'Africa/Johannesburg') as m_start,
           ((p_month + interval '1 month')::timestamp at time zone 'Africa/Johannesburg') as m_end
  ),
  members as (
    select p.id, p.created_at from public.profiles p
    where coalesce(p.onboarding_complete, false) and not public.is_staff_profile(p.id)
  ),
  -- On a paid pass on the 1st (not a comp / free first class / staff pass / single class).
  active_pkg as (
    select distinct uc.profile_id from public.user_credits uc, bounds b
    where uc.refunded_at is null
      and coalesce(uc.purchased_at, uc.created_at) < b.m_start
      and (uc.expires_at > b.m_start
           or (uc.expires_at is null and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0)))
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment')
      and coalesce(uc.category::text, '') not in ('complimentary', 'staff', 'cafe', 'mat_towel')
      and coalesce(uc.credits_total, 0) <> 1
  ),
  last_visit as (
    select bk.profile_id, max(c.starts_at) as last_at
    from public.bookings bk join public.classes c on c.id = bk.class_id, bounds b
    where bk.status::text = 'attended' and c.starts_at < b.m_start
    group by bk.profile_id
  ),
  drop_in as (
    select distinct uc.profile_id from public.user_credits uc, bounds b
    where uc.refunded_at is null
      and coalesce(uc.credits_total, 0) = 1
      and coalesce(uc.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone', 'manual_assignment', 'manual_green_point')
      and coalesce(uc.purchased_at, uc.created_at) >= b.m_start - interval '60 days'
      and coalesce(uc.purchased_at, uc.created_at) < b.m_start
    union
    select distinct bk.profile_id from public.bookings bk, bounds b
    where bk.paid_amount_zar > 0
      and bk.paid_at >= b.m_start - interval '60 days' and bk.paid_at < b.m_start
      and coalesce(bk.paid_where, '') not ilike 'Pass loaded%'
      and coalesce(bk.paid_where, '') not ilike '%waterkant%'
  ),
  ever_pass as (
    select distinct uc.profile_id from public.user_credits uc, bounds b
    where coalesce(uc.yoco_payment_id, '') <> 'welcome_comp'
      and coalesce(uc.purchased_at, uc.created_at) < b.m_start
  )
  select 'drop_in_clients', m.id from members m join drop_in d on d.profile_id = m.id
  where m.id not in (select a.profile_id from active_pkg a)
  union all
  select 'never_came', m.id from members m, bounds b
  where m.created_at < b.m_start
    and m.id not in (select lv.profile_id from last_visit lv)
    and m.id not in (select e.profile_id from ever_pass e)
  union all
  select 'stopped_coming', m.id from members m join last_visit lv on lv.profile_id = m.id, bounds b
  where lv.last_at < b.m_start - interval '30 days'
    and m.id not in (select a.profile_id from active_pkg a)
  union all
  select 'new_signups', m.id from members m, bounds b
  where m.created_at >= b.m_start and m.created_at < b.m_end
  union all
  select distinct 'members_friends', ci.invitee_id from public.class_invites ci
  join members m on m.id = ci.invitee_id, bounds b
  where ci.created_at >= b.m_start and ci.created_at < b.m_end
    and ci.status not in ('declined', 'cancelled')
    and ci.invitee_id not in (select a.profile_id from active_pkg a);
$$;

revoke all on function public._sales_target_members(date) from public, anon, authenticated;

create or replace function public.sales_target_group_people(p_month date, p_group text)
returns table (
  profile_id uuid,
  full_name text,
  phone text,
  signed_up_at timestamptz,
  last_visit_at timestamptz,
  contacted_by_name text,
  contacted_by uuid,
  contacted_at timestamptz,
  bought_name text,
  bought_at timestamptz,
  counts boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if not public.has_any_role(array['director', 'management']) then
    raise exception 'Directors and management only';
  end if;

  return query
  with bounds as (
    select (p_month::timestamp at time zone 'Africa/Johannesburg') as m_start,
           ((p_month + interval '1 month')::timestamp at time zone 'Africa/Johannesburg') as m_end
  ),
  people as (
    select distinct m.profile_id from public._sales_target_members(p_month) m where m.group_key = p_group
  ),
  pkg_ids as (
    -- This month's package lines, plus passes that count as them (e.g. Continuous access).
    select stp.product_id from public.sales_target_packages stp
    where stp.month = p_month and stp.line_kind = 'package'
    union
    select a.alias_product_id from public.sales_target_product_aliases a
    join public.sales_target_packages stp on stp.product_id = a.product_id
    where stp.month = p_month and stp.line_kind = 'package'
  ),
  -- First package sale this month: online Yoco (day paid) or Longkloof desk (day recorded).
  sales as (
    select distinct on (uc.profile_id) uc.profile_id,
           coalesce(a.product_id, uc.product_id) as product_id,
           case when uc.yoco_payment_id = 'manual_studio' then uc.created_at else uc.purchased_at end as sold_at
    from public.user_credits uc
    left join public.sales_target_product_aliases a on a.alias_product_id = uc.product_id, bounds b
    where uc.refunded_at is null
      and uc.profile_id in (select pp.profile_id from people pp)
      and uc.product_id in (select pk.product_id from pkg_ids pk)
      and uc.yoco_payment_id is not null
      and uc.yoco_payment_id not in ('yoco_checkout', 'manual_assignment', 'free_intro', 'manual_component',
                                     'manual_green_point', 'manual_gift_voucher', 'welcome_comp', 'comp_wellzone')
      and (case when uc.yoco_payment_id = 'manual_studio' then uc.created_at else uc.purchased_at end) >= b.m_start
      and (case when uc.yoco_payment_id = 'manual_studio' then uc.created_at else uc.purchased_at end) < b.m_end
    order by uc.profile_id, sold_at
  ),
  visits as (
    select bk.profile_id, max(c.starts_at) as last_at
    from public.bookings bk join public.classes c on c.id = bk.class_id
    where bk.status::text = 'attended' and c.starts_at <= now()
      and bk.profile_id in (select pp.profile_id from people pp)
    group by bk.profile_id
  )
  select p.id,
         nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
         p.phone,
         p.created_at,
         v.last_at,
         nullif(trim(concat_ws(' ', cb.first_name, cb.last_name)), ''),
         c.contacted_by,
         c.contacted_at,
         pr.name,
         s.sold_at,
         (c.contacted_at is not null and s.sold_at is not null
          and (s.sold_at at time zone 'Africa/Johannesburg')::date
              between (c.contacted_at at time zone 'Africa/Johannesburg')::date
                  and (c.contacted_at at time zone 'Africa/Johannesburg')::date + 7)
  from people pp
  join public.profiles p on p.id = pp.profile_id
  left join visits v on v.profile_id = p.id
  left join public.sales_target_contacts c
    on c.month = p_month and c.group_key = p_group and c.profile_id = p.id
  left join public.profiles cb on cb.id = c.contacted_by
  left join sales s on s.profile_id = p.id
  left join public.products pr on pr.id = s.product_id;
end;
$$;

revoke all on function public.sales_target_group_people(date, text) from public, anon;
grant execute on function public.sales_target_group_people(date, text) to authenticated;

create or replace function public.sales_target_group_summary(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb := '{}'::jsonb;
  g record;
begin
  if not public.has_any_role(array['director', 'management']) then
    raise exception 'Directors and management only';
  end if;
  for g in select distinct group_key from public.sales_target_groups where month = p_month loop
    v := v || jsonb_build_object(g.group_key, (
      select jsonb_build_object('people', count(*), 'counted', count(*) filter (where x.counts))
      from public.sales_target_group_people(p_month, g.group_key) x
    ));
  end loop;
  return v;
end;
$$;

revoke all on function public.sales_target_group_summary(date) from public, anon;
grant execute on function public.sales_target_group_summary(date) to authenticated;

-- Check: people and counted sales in each January group.
select g.label, count(m.profile_id) as people
from public.sales_target_groups g
left join public._sales_target_members(date '2027-01-01') m on m.group_key = g.group_key
where g.month = date '2027-01-01'
group by g.label, g.sort order by g.sort;
