-- Free first class (26 Dec):
-- 1. The offer runs until 31 Mar 2027 (was 31 Dec 2026). Passes from it expire then too.
-- 2. Until 31 Dec 2026 anyone new gets it; from 1 Jan 2027 only members in South Africa with a
--    South African mobile number.

insert into public.studio_settings (key, value)
values ('welcome_comp_until', '2027-03-31')
on conflict (key) do update set value = excluded.value;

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
  -- From 1 Jan 2027, locals only: anywhere in South Africa, with a South African mobile number.
  -- Until then, anyone new gets it (as since 27 Nov).
  if now() >= timestamptz '2027-01-01 00:00:00+02' then
    if lower(trim(coalesce(new.country, ''))) <> 'south africa' then return new; end if;
    if not public.is_sa_mobile(new.phone) then return new; end if;
  end if;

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

-- Check: should show 2027-03-31 and "SA only from 1 Jan".
select 'offer ends' as what, value as detail from public.studio_settings where key = 'welcome_comp_until'
union all
select 'rule', case when prosrc like '%2027-01-01%' then 'SA only from 1 Jan' else 'old version' end
from pg_proc where proname = 'grant_welcome_comp';
