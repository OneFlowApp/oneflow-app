-- Free first class: anywhere in South Africa now, not only Cape Town (25 Dec). Still needs a
-- South African mobile number.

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
  -- Locals only: anywhere in South Africa, with a South African mobile number.
  if lower(trim(coalesce(new.country, ''))) <> 'south africa' then return new; end if;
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

-- Check: should say "South Africa, any city".
select case when prosrc like '%south africa%' and prosrc not like '%cape town%' then 'South Africa, any city'
            else 'old version' end as welcome_comp
from pg_proc where proname = 'grant_welcome_comp';
