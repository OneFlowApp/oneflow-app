-- Klaviyo (31 Dec): member_status on every profile (active / lapsed / churned / never_started),
-- matching Reports → Members, so Klaviyo segments can use it. Refreshed nightly, as status changes
-- with time (e.g. someone becomes lapsed 30 days after their last class).

create or replace function public.klaviyo_profile_payload(p_profile_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'email', p.email,
    'first_name', p.first_name,
    'last_name', p.last_name,
    'phone', p.phone,
    'city', p.city,
    'country', p.country,
    'marketing_opt_in', coalesce(p.marketing_opt_in, false),
    'marketing_opt_in_at', p.marketing_opt_in_at,
    'member_since', p.created_at,
    'is_staff', public.is_staff_profile(p.id),
    'classes_attended', (select count(*) from public.bookings b
                         where b.profile_id = p.id and b.status::text = 'attended'),
    'last_class_at', (select max(c.starts_at) from public.bookings b
                      join public.classes c on c.id = b.class_id
                      where b.profile_id = p.id and b.status::text = 'attended'),
    'last_booked_at', (select max(b.created_at) from public.bookings b where b.profile_id = p.id),
    'favourite_class_type', (select c.class_type from public.bookings b
                             join public.classes c on c.id = b.class_id
                             where b.profile_id = p.id and b.status::text = 'attended'
                             group by c.class_type order by count(*) desc limit 1),
    'active_pass', (select uc.product_name from public.user_credits uc
                    where uc.profile_id = p.id
                      and (uc.expires_at is null or uc.expires_at > now())
                      and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0)
                      and coalesce(uc.yoco_payment_id, '') <> 'comp_wellzone'
                    order by uc.expires_at desc nulls first limit 1),
    -- Same groups as Reports → Members: active, lapsed (30–60 days), churned (60+), never_started.
    'member_status', (
      with x as (
        select
          (select max(c.starts_at) from public.bookings b join public.classes c on c.id = b.class_id
            where b.profile_id = p.id and b.status::text = 'attended') as last_at,
          exists (select 1 from public.user_credits uc
                  where uc.profile_id = p.id and uc.refunded_at is null
                    and (uc.expires_at is null or uc.expires_at > now())
                    and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0)
                    and coalesce(uc.category::text, '') not in ('cafe', 'mat_towel')) as has_pass,
          exists (select 1 from public.user_credits uc where uc.profile_id = p.id) as ever_pass
      )
      select case
        when has_pass or last_at >= now() - interval '30 days' then 'active'
        when last_at >= now() - interval '60 days' then 'lapsed'
        when last_at is null and not ever_pass then 'never_started'
        else 'churned'
      end from x
    ),
    'active_pass_expires_at', (select max(uc.expires_at) from public.user_credits uc
                               where uc.profile_id = p.id
                                 and (uc.expires_at is null or uc.expires_at > now())
                                 and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0))
  )
  from public.profiles p where p.id = p_profile_id;
$$;
revoke all on function public.klaviyo_profile_payload(uuid) from public, anon, authenticated;
grant execute on function public.klaviyo_profile_payload(uuid) to service_role;

-- Nightly: send every member again so their status in Klaviyo stays current.
create or replace function public.klaviyo_queue_all_profiles()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.klaviyo_outbox (kind, profile_id)
  select 'profile', p.id from public.profiles p
  where coalesce(p.email, '') <> ''
    and not exists (select 1 from public.klaviyo_outbox o
                    where o.profile_id = p.id and o.kind = 'profile' and o.sent_at is null);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.klaviyo_queue_all_profiles() from public, anon, authenticated;

do $$
declare j bigint;
begin
  select jobid into j from cron.job where jobname = 'klaviyo-nightly-refresh' limit 1;
  if j is not null then perform cron.unschedule(j); end if;
end $$;
select cron.schedule('klaviyo-nightly-refresh', '15 0 * * *', $$ select public.klaviyo_queue_all_profiles(); $$);

-- First refresh now.
select public.klaviyo_queue_all_profiles() as members_queued;
