-- Sales targets (31 Dec): monthly targets set by directors, published to management.
-- 1. sales_target_months: one row per month, draft or published.
-- 2. sales_target_goals: the rand goal (directors only, management can't read it).
-- 3. sales_target_packages: target quantity per package per month (matched by product ID).
-- 4. sales_target_product_aliases: other products that count as a target package
--    (e.g. "On The Mat 1 Month (Continuous access)" counts as On The Mat 1 Month).
-- 5. sales_target_groups: the five contact groups per month, target and owner.
-- January 2027 is loaded as a draft, ready to publish.

create table if not exists public.sales_target_months (
  month date primary key check (extract(day from month) = 1),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_by uuid references public.profiles (id) on delete set null,
  published_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.sales_target_goals (
  month date primary key references public.sales_target_months (month) on delete cascade,
  goal_zar numeric not null default 0 check (goal_zar >= 0)
);

create table if not exists public.sales_target_packages (
  month date not null references public.sales_target_months (month) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  target integer not null default 0 check (target >= 0),
  -- 'package' counts in the package total; 'drop_in' is one of the three drop ins.
  line_kind text not null default 'package' check (line_kind in ('package', 'drop_in')),
  -- For drop ins: which single classes paid at the desk count towards it.
  drop_in_room text check (drop_in_room in ('mat', 'reformer', 'wellzone')),
  -- One of the packages "Push first" chooses from.
  push_first boolean not null default false,
  sort integer not null default 0,
  primary key (month, product_id)
);

create table if not exists public.sales_target_product_aliases (
  alias_product_id uuid primary key references public.products (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade
);

create table if not exists public.sales_target_groups (
  month date not null references public.sales_target_months (month) on delete cascade,
  group_key text not null,
  label text not null,
  target integer not null default 0 check (target >= 0),
  owner_id uuid references public.profiles (id) on delete set null,
  sort integer not null default 0,
  primary key (month, group_key)
);

alter table public.sales_target_months enable row level security;
alter table public.sales_target_goals enable row level security;
alter table public.sales_target_packages enable row level security;
alter table public.sales_target_product_aliases enable row level security;
alter table public.sales_target_groups enable row level security;

-- Directors: everything.
drop policy if exists stm_director on public.sales_target_months;
create policy stm_director on public.sales_target_months for all to authenticated
  using (public.has_any_role(array['director'])) with check (public.has_any_role(array['director']));
drop policy if exists stg_director on public.sales_target_goals;
create policy stg_director on public.sales_target_goals for all to authenticated
  using (public.has_any_role(array['director'])) with check (public.has_any_role(array['director']));
drop policy if exists stp_director on public.sales_target_packages;
create policy stp_director on public.sales_target_packages for all to authenticated
  using (public.has_any_role(array['director'])) with check (public.has_any_role(array['director']));
drop policy if exists sta_director on public.sales_target_product_aliases;
create policy sta_director on public.sales_target_product_aliases for all to authenticated
  using (public.has_any_role(array['director'])) with check (public.has_any_role(array['director']));
drop policy if exists stgr_director on public.sales_target_groups;
create policy stgr_director on public.sales_target_groups for all to authenticated
  using (public.has_any_role(array['director'])) with check (public.has_any_role(array['director']));

-- Management: read published months, their package targets and groups. Never the rand goal.
drop policy if exists stm_management_read on public.sales_target_months;
create policy stm_management_read on public.sales_target_months for select to authenticated
  using (status = 'published' and public.has_any_role(array['management']));
drop policy if exists stp_management_read on public.sales_target_packages;
create policy stp_management_read on public.sales_target_packages for select to authenticated
  using (public.has_any_role(array['management']) and exists (
    select 1 from public.sales_target_months m where m.month = sales_target_packages.month and m.status = 'published'));
drop policy if exists stgr_management_read on public.sales_target_groups;
create policy stgr_management_read on public.sales_target_groups for select to authenticated
  using (public.has_any_role(array['management']) and exists (
    select 1 from public.sales_target_months m where m.month = sales_target_groups.month and m.status = 'published'));
drop policy if exists sta_management_read on public.sales_target_product_aliases;
create policy sta_management_read on public.sales_target_product_aliases for select to authenticated
  using (public.has_any_role(array['management']));

grant select, insert, update, delete on public.sales_target_months, public.sales_target_goals,
  public.sales_target_packages, public.sales_target_product_aliases, public.sales_target_groups to authenticated;
grant all on public.sales_target_months, public.sales_target_goals, public.sales_target_packages,
  public.sales_target_product_aliases, public.sales_target_groups to service_role;

-- January 2027 draft.
insert into public.sales_target_months (month, status) values (date '2027-01-01', 'draft')
on conflict (month) do nothing;
insert into public.sales_target_goals (month, goal_zar) values (date '2027-01-01', 450000)
on conflict (month) do update set goal_zar = excluded.goal_zar;

with wanted(name, target, line_kind, drop_in_room, push_first, sort) as (
  values
    ('On The Mat 1 Month', 74, 'package', null, true, 1),
    ('Reformer Kloof 8', 40, 'package', null, true, 2),
    ('Wellzone 1 Month', 31, 'package', null, false, 3),
    ('Double Flow', 25, 'package', null, true, 4),
    ('Reformer Kloof 4', 20, 'package', null, false, 5),
    ('6 Pack', 15, 'package', null, false, 6),
    ('On The Mat Drop In', 100, 'drop_in', 'mat', false, 7),
    ('Reformer Drop In', 60, 'drop_in', 'reformer', false, 8),
    ('Wellzone Drop In', 55, 'drop_in', 'wellzone', false, 9)
),
matched as (
  select distinct on (w.name) w.*, p.id as product_id
  from wanted w
  join public.products p on lower(trim(p.name)) = lower(w.name)
  order by w.name, coalesce(p.is_active, false) desc, p.id
)
insert into public.sales_target_packages (month, product_id, target, line_kind, drop_in_room, push_first, sort)
select date '2027-01-01', product_id, target, line_kind, drop_in_room, push_first, sort from matched
on conflict (month, product_id) do update
  set target = excluded.target, line_kind = excluded.line_kind,
      drop_in_room = excluded.drop_in_room, push_first = excluded.push_first, sort = excluded.sort;

-- "Continuous access" versions count as the monthly pass.
insert into public.sales_target_product_aliases (alias_product_id, product_id)
select a.id, m.id
from public.products a
join public.products m on lower(trim(m.name)) = case
    when a.name ilike 'On The Mat 1 Month (Continuous%' then 'on the mat 1 month'
    when a.name ilike 'Wellzone 1 Month (Continuous%' then 'wellzone 1 month'
  end
where a.id <> m.id
on conflict (alias_product_id) do update set product_id = excluded.product_id;

insert into public.sales_target_groups (month, group_key, label, target, sort) values
  (date '2027-01-01', 'drop_in_clients', 'Drop in clients', 54, 1),
  (date '2027-01-01', 'never_came', 'Signed up, never came', 47, 2),
  (date '2027-01-01', 'stopped_coming', 'Stopped coming', 40, 3),
  (date '2027-01-01', 'new_signups', 'New signups', 34, 4),
  (date '2027-01-01', 'members_friends', 'Members'' friends', 30, 5)
on conflict (month, group_key) do update set label = excluded.label, target = excluded.target, sort = excluded.sort;

-- Check: every package should be matched, and "Brings in" should be R450 050.
with wanted(name, target, sort) as (
  values ('On The Mat 1 Month', 74, 1), ('Reformer Kloof 8', 40, 2), ('Wellzone 1 Month', 31, 3),
         ('Double Flow', 25, 4), ('Reformer Kloof 4', 20, 5), ('6 Pack', 15, 6),
         ('On The Mat Drop In', 100, 7), ('Reformer Drop In', 60, 8), ('Wellzone Drop In', 55, 9)
)
select w.name as package,
       coalesce(m.name, '*** NOT FOUND ***') as matched_product,
       w.target,
       m.price_zar,
       w.target * coalesce(m.price_zar, 0) as brings_in,
       (select string_agg(a2.name, ', ') from public.sales_target_product_aliases al
          join public.products a2 on a2.id = al.alias_product_id where al.product_id = m.id) as also_counts
from wanted w
left join lateral (
  select p.id, p.name, p.price_zar
  from public.sales_target_packages t join public.products p on p.id = t.product_id
  where t.month = date '2027-01-01' and lower(trim(p.name)) = lower(w.name)
  limit 1
) m on true
union all
select 'TOTAL brings in', null, null, null,
       (select sum(t.target * p.price_zar) from public.sales_target_packages t
          join public.products p on p.id = t.product_id where t.month = date '2027-01-01'), null;
