-- 31 Dec: free first class.
-- 1. The offer now ends 28 Feb 2027 (was 31 Mar). Passes from it expire then.
-- 2. Unused free first class passes already given (most expire tonight) now last until 28 Feb.
-- 3. Locals already in the app who have never booked a class and never had the free class get it
--    now: South Africa + South African mobile, sign-up finished, not staff.
-- 4. Bookings marked Not paid yet that the free class now covers are paid from it.

update public.studio_settings set value = '2027-02-28' where key = 'welcome_comp_until';

do $$
declare
  v_expires timestamptz := ((date '2027-02-28' + 1)::timestamp at time zone 'Africa/Johannesburg') - interval '1 millisecond';
  pr record;
begin
  -- 2. Extend unused ones (and pull back any set to 31 Mar since 26 Dec).
  update public.user_credits
     set expires_at = v_expires
   where yoco_payment_id = 'welcome_comp'
     and refunded_at is null
     and coalesce(credits_remaining, 0) > 0;

  -- 3. Give it to locals who never booked.
  select * into pr from public.products where name = 'Welcome Comp Class' limit 1;
  if pr.id is not null then
    insert into public.user_credits (profile_id, product_id, product_name, category, allowed_class_types,
                                     credits_total, credits_remaining, is_unlimited, expires_at,
                                     yoco_payment_id, mat_access, towel_access, purchased_at, access_scope)
    select p.id, pr.id, pr.name, pr.category, pr.allowed_class_types,
           1, 1, false, v_expires,
           'welcome_comp', false, false, now(), 'longkloof'
      from public.profiles p
     where coalesce(p.onboarding_complete, false)
       and lower(trim(coalesce(p.country, ''))) = 'south africa'
       and public.is_sa_mobile(p.phone)
       and not public.is_staff_profile(p.id)
       and not exists (select 1 from public.bookings b where b.profile_id = p.id)
       and not exists (select 1 from public.user_credits uc
                       where uc.profile_id = p.id and uc.yoco_payment_id = 'welcome_comp');
  end if;
end $$;

-- 4. Not-paid-yet bookings the (now extended) free class covers.
with pick as (
  select distinct on (uc.id) b.id as booking_id, uc.id as credit_id
  from public.bookings b
  join public.classes c on c.id = b.class_id
  join public.user_credits uc on uc.profile_id = b.profile_id
  where b.unpaid and b.credit_id is null and b.status::text = 'confirmed'
    and uc.yoco_payment_id = 'welcome_comp' and coalesce(uc.credits_remaining, 0) > 0
    and uc.refunded_at is null
    and (c.starts_at at time zone 'Africa/Johannesburg')::date <= (uc.expires_at at time zone 'Africa/Johannesburg')::date
  order by uc.id, c.starts_at
),
paid as (
  update public.bookings b
     set credit_id = pick.credit_id, payment_method = 'credit', unpaid = false,
         paid_at = now(), paid_where = 'Pass loaded: Welcome Comp Class'
    from pick where b.id = pick.booking_id
  returning pick.credit_id
)
update public.user_credits uc set credits_remaining = credits_remaining - 1
  from paid where uc.id = paid.credit_id;

-- Check
select 'offer ends' as what, value as detail from public.studio_settings where key = 'welcome_comp_until'
union all
select 'unused free classes, now until 28 Feb', count(*)::text from public.user_credits
 where yoco_payment_id = 'welcome_comp' and coalesce(credits_remaining, 0) > 0 and refunded_at is null
union all
select 'given today to locals who never booked', count(*)::text from public.user_credits
 where yoco_payment_id = 'welcome_comp' and purchased_at >= now() - interval '10 minutes';
