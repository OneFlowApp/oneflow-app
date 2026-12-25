-- Sign-up changes (25 Dec):
-- 1. Marketing opt-in is stored on the member's profile, with when it last changed.
-- 2. Age is worked out from date of birth (no longer asked separately).
-- 3. The free first class (welcome comp) only goes to members in Cape Town with a South African
--    mobile number. Members now choose a country (full list), then a city: a list for South
--    Africa, typed elsewhere. Saved in country and city, and as "City, Country" in location.
-- 4. Existing members start opted in to marketing; they can switch it off in Me -> Settings.

alter table public.profiles add column if not exists marketing_opt_in boolean not null default false;
alter table public.profiles add column if not exists marketing_opt_in_at timestamptz;
alter table public.profiles add column if not exists country text;
alter table public.profiles add column if not exists city text;

create or replace function public.profiles_stamp_marketing_and_age()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if tg_op = 'INSERT' or new.marketing_opt_in is distinct from old.marketing_opt_in then
    new.marketing_opt_in_at := now();
  end if;
  if new.date_of_birth is not null then
    new.age := extract(year from age((now() at time zone 'Africa/Johannesburg')::date, new.date_of_birth))::int;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_stamp_marketing_and_age on public.profiles;
create trigger profiles_stamp_marketing_and_age
  before insert or update of marketing_opt_in, date_of_birth on public.profiles
  for each row execute function public.profiles_stamp_marketing_and_age();

-- Existing members: opted in (Jeanae's decision, 25 Dec). The trigger above stamps the date.
update public.profiles set marketing_opt_in = true where marketing_opt_in = false and marketing_opt_in_at is null;

-- South African mobile: 06x/07x/08x and 9 more digits, or the same with +27 / 27 in front.
create or replace function public.is_sa_mobile(p_phone text)
returns boolean
language sql
immutable
as $$
  select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') ~ '^(0|27)[678][0-9]{8}$';
$$;

create or replace function public.grant_welcome_comp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_until date;
  v_expires timestamptz;
  pr public.products;
begin
  if not coalesce(new.onboarding_complete, false) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.onboarding_complete, false) then return new; end if;
  if public.is_staff_profile(new.id) then return new; end if;
  -- Locals only: Cape Town and a South African mobile number.
  if lower(trim(coalesce(new.country, ''))) <> 'south africa' then return new; end if;
  if lower(trim(coalesce(new.city, ''))) <> 'cape town' then return new; end if;
  if not public.is_sa_mobile(new.phone) then return new; end if;

  v_until := nullif((select value from public.studio_settings where key = 'welcome_comp_until'), '')::date;
  if v_until is null then return new; end if;
  v_expires := ((v_until + 1)::timestamp at time zone 'Africa/Johannesburg') - interval '1 millisecond';
  if now() > v_expires then return new; end if;

  if exists (select 1 from public.user_credits where profile_id = new.id and yoco_payment_id = 'welcome_comp') then
    return new;
  end if;

  select * into pr from public.products where name = 'Welcome Comp Class' limit 1;
  if pr.id is null then return new; end if;

  insert into public.user_credits (profile_id, product_id, product_name, category, allowed_class_types,
                                   credits_total, credits_remaining, is_unlimited, expires_at,
                                   yoco_payment_id, mat_access, towel_access, purchased_at, access_scope)
  values (new.id, pr.id, pr.name, pr.category, pr.allowed_class_types,
          1, 1, false, v_expires,
          'welcome_comp', false, false, now(), 'longkloof');
  return new;
exception when others then
  raise warning 'grant_welcome_comp failed for %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- Check: should show the four new columns, "locals only" and how many members are opted in.
select 'column' as what, column_name as detail from information_schema.columns
 where table_schema = 'public' and table_name = 'profiles' and column_name in ('marketing_opt_in', 'marketing_opt_in_at', 'country', 'city')
union all
select 'welcome comp', case when prosrc like '%is_sa_mobile%' then 'locals only' else 'old version' end
  from pg_proc where proname = 'grant_welcome_comp'
union all
select 'members opted in', count(*)::text from public.profiles where marketing_opt_in;
