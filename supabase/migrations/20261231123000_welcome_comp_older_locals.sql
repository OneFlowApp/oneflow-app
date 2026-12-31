-- 31 Dec: members who signed up before 25 Dec have no country saved (the field came with the new
-- sign-up form), so the "South Africa" check skipped all of them. For them, a South African mobile
-- number is the test for local. Members who did choose a country outside South Africa are left out.

insert into public.user_credits (profile_id, product_id, product_name, category, allowed_class_types,
                                 credits_total, credits_remaining, is_unlimited, expires_at,
                                 yoco_payment_id, mat_access, towel_access, purchased_at, access_scope)
select p.id, pr.id, pr.name, pr.category, pr.allowed_class_types,
       1, 1, false,
       ((date '2027-02-28' + 1)::timestamp at time zone 'Africa/Johannesburg') - interval '1 millisecond',
       'welcome_comp', false, false, now(), 'longkloof'
  from public.profiles p
  cross join (select * from public.products where name = 'Welcome Comp Class' limit 1) pr
 where coalesce(p.onboarding_complete, false)
   and public.is_sa_mobile(p.phone)
   and (coalesce(trim(p.country), '') = '' or lower(trim(p.country)) = 'south africa')
   and not public.is_staff_profile(p.id)
   and not exists (select 1 from public.bookings b where b.profile_id = p.id)
   and not exists (select 1 from public.user_credits uc
                   where uc.profile_id = p.id and uc.yoco_payment_id = 'welcome_comp');

-- Check
select count(*) as given_now
from public.user_credits
where yoco_payment_id = 'welcome_comp' and purchased_at >= now() - interval '10 minutes';
