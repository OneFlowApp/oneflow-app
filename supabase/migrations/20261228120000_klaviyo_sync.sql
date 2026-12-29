-- Klaviyo (28 Dec): send members and their app activity to Klaviyo.
-- 1. Every member goes to Klaviyo as a profile (name, email, mobile, city, country, member details).
--    Only members with marketing_opt_in are SUBSCRIBED to the marketing list; the rest are
--    unsubscribed, so Klaviyo never sends them marketing.
-- 2. Activity events for flows: Signed Up, Booked Class, Attended Class, Cancelled Class,
--    Bought Pass, Marketing Opt In / Opt Out.
-- Changes go into public.klaviyo_outbox; the klaviyo-sync function sends them every 5 minutes.

create table if not exists public.klaviyo_outbox (
  id bigserial primary key,
  kind text not null check (kind in ('profile', 'event')),
  profile_id uuid not null,
  metric text,
  properties jsonb not null default '{}'::jsonb,
  value numeric,
  occurred_at timestamptz not null default now(),
  unique_id text unique,
  attempts int not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists klaviyo_outbox_unsent on public.klaviyo_outbox (id) where sent_at is null;
alter table public.klaviyo_outbox enable row level security;
revoke all on public.klaviyo_outbox from anon, authenticated;
grant all on public.klaviyo_outbox to service_role;
grant usage, select on sequence public.klaviyo_outbox_id_seq to service_role;

-- Queue a profile update (one waiting row per member is enough).
create or replace function public.klaviyo_queue_profile(p_profile_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_profile_id is null then return; end if;
  if exists (select 1 from public.klaviyo_outbox
             where profile_id = p_profile_id and kind = 'profile' and sent_at is null and attempts < 5) then
    return;
  end if;
  insert into public.klaviyo_outbox (kind, profile_id) values ('profile', p_profile_id);
end $$;

create or replace function public.klaviyo_queue_event(
  p_profile_id uuid, p_metric text, p_unique_id text, p_properties jsonb, p_value numeric default null
) returns void language plpgsql security definer set search_path = public as $$
begin
  if p_profile_id is null then return; end if;
  insert into public.klaviyo_outbox (kind, profile_id, metric, unique_id, properties, value)
  values ('event', p_profile_id, p_metric, p_unique_id, coalesce(p_properties, '{}'::jsonb), p_value)
  on conflict (unique_id) do nothing;
end $$;

-- Profiles: details changed, signed up, opted in / out.
create or replace function public.klaviyo_on_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT'
       or new.first_name is distinct from old.first_name
       or new.last_name is distinct from old.last_name
       or new.email is distinct from old.email
       or new.phone is distinct from old.phone
       or new.city is distinct from old.city
       or new.country is distinct from old.country
       or new.marketing_opt_in is distinct from old.marketing_opt_in
       or new.onboarding_complete is distinct from old.onboarding_complete then
      perform public.klaviyo_queue_profile(new.id);
    end if;
    if coalesce(new.onboarding_complete, false)
       and (tg_op = 'INSERT' or not coalesce(old.onboarding_complete, false)) then
      perform public.klaviyo_queue_event(new.id, 'Signed Up', 'signup:' || new.id,
        jsonb_build_object('city', new.city, 'country', new.country));
    end if;
    if tg_op = 'UPDATE' and new.marketing_opt_in is distinct from old.marketing_opt_in then
      perform public.klaviyo_queue_event(new.id,
        case when new.marketing_opt_in then 'Marketing Opt In' else 'Marketing Opt Out' end,
        'optin:' || new.id || ':' || extract(epoch from now())::bigint, '{}'::jsonb);
    end if;
  exception when others then
    raise warning 'klaviyo_on_profile: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists zz_klaviyo_profile on public.profiles;
create trigger zz_klaviyo_profile
  after insert or update on public.profiles
  for each row execute function public.klaviyo_on_profile();

-- Bookings: booked, attended, cancelled.
create or replace function public.klaviyo_on_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c record;
  props jsonb;
begin
  begin
    select name, class_type, starts_at, location::text as location, is_free
      into c from public.classes where id = new.class_id;
    props := jsonb_build_object(
      'class_name', c.name,
      'class_type', c.class_type,
      'class_starts_at', c.starts_at,
      'room', c.location,
      'complimentary', coalesce(c.is_free, false) or new.payment_method::text = 'free',
      'booking_id', new.id
    );
    if tg_op = 'INSERT' and new.status::text in ('confirmed', 'attended') then
      perform public.klaviyo_queue_event(new.profile_id, 'Booked Class', 'booked:' || new.id, props);
    end if;
    if new.status::text = 'attended' and (tg_op = 'INSERT' or old.status::text is distinct from 'attended') then
      perform public.klaviyo_queue_event(new.profile_id, 'Attended Class', 'attended:' || new.id, props);
      perform public.klaviyo_queue_profile(new.profile_id);
    end if;
    if tg_op = 'UPDATE' and new.status::text = 'cancelled' and old.status::text <> 'cancelled' then
      perform public.klaviyo_queue_event(new.profile_id, 'Cancelled Class', 'cancelled:' || new.id, props);
    end if;
  exception when others then
    raise warning 'klaviyo_on_booking: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists zz_klaviyo_booking on public.bookings;
create trigger zz_klaviyo_booking
  after insert or update of status on public.bookings
  for each row execute function public.klaviyo_on_booking();

-- Passes bought (not comps or the free first class).
create or replace function public.klaviyo_on_credit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if coalesce(new.yoco_payment_id, '') not in ('welcome_comp', 'comp_wellzone')
       and coalesce(new.amount_paid_zar, 0) > 0 then
      perform public.klaviyo_queue_event(new.profile_id, 'Bought Pass', 'pass:' || new.id,
        jsonb_build_object(
          'pass_name', new.product_name,
          'category', new.category::text,
          'unlimited', coalesce(new.is_unlimited, false),
          'credits', new.credits_remaining,
          'expires_at', new.expires_at
        ),
        new.amount_paid_zar);
    end if;
    perform public.klaviyo_queue_profile(new.profile_id);
  exception when others then
    raise warning 'klaviyo_on_credit: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists zz_klaviyo_credit on public.user_credits;
create trigger zz_klaviyo_credit
  after insert on public.user_credits
  for each row execute function public.klaviyo_on_credit();

-- Member details for Klaviyo segments, worked out when a profile is sent.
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
    'active_pass_expires_at', (select max(uc.expires_at) from public.user_credits uc
                               where uc.profile_id = p.id
                                 and (uc.expires_at is null or uc.expires_at > now())
                                 and (coalesce(uc.is_unlimited, false) or coalesce(uc.credits_remaining, 0) > 0))
  )
  from public.profiles p where p.id = p_profile_id;
$$;
revoke all on function public.klaviyo_profile_payload(uuid) from public, anon, authenticated;
grant execute on function public.klaviyo_profile_payload(uuid) to service_role;

-- First load: every member with an email.
insert into public.klaviyo_outbox (kind, profile_id)
select 'profile', p.id from public.profiles p
where coalesce(p.email, '') <> ''
  and not exists (select 1 from public.klaviyo_outbox o
                  where o.profile_id = p.id and o.kind = 'profile' and o.sent_at is null);

-- Every 5 minutes, send what's waiting.
do $$
declare j bigint;
begin
  select jobid into j from cron.job where jobname = 'klaviyo-sync' limit 1;
  if j is not null then perform cron.unschedule(j); end if;
end $$;

select cron.schedule(
  'klaviyo-sync',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://ubseyvrnravzwiqfxacz.supabase.co/functions/v1/klaviyo-sync',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $$
);

-- Check: members waiting to be sent, and the schedule.
select 'members waiting' as what, count(*)::text as detail from public.klaviyo_outbox where sent_at is null
union all
select 'schedule', schedule from cron.job where jobname = 'klaviyo-sync';
