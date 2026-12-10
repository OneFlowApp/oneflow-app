-- Staff could book THEMSELVES into any class with no pass (the staff exception was meant for
-- adding other people, e.g. walk-ins). Found on 10 Dec: Lebone Sebolai (guide) booked herself
-- into Reformer LIIT with no pass.
-- Now: when staff book themselves with no pass, Flow Points or free class, the booking still goes
-- through but is marked Not paid yet (red tag), and is paid automatically when a pass is loaded.
-- Members are unchanged (still need a pass). Staff booking other people are unchanged.

create or replace function public.enforce_booking_has_payment()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  no_payment boolean :=
    new.status::text in ('confirmed', 'attended')
    and new.credit_id is null
    and coalesce(new.payment_method::text, '') not in ('free', 'flow_points');
begin
  if auth.uid() is null then
    return new;
  end if;
  if public.has_any_role(array['director','management','front_desk','guide','boh','team','marketing']) then
    if no_payment and new.profile_id = auth.uid() then
      new.unpaid := true;
    end if;
    return new;
  end if;
  if no_payment then
    raise exception 'Please choose a pass to book this class';
  end if;
  return new;
end;
$$;

-- Lebone's booking from 9 Dec: mark it Not paid yet.
update public.bookings b
   set unpaid = true
  from public.profiles p
 where p.id = b.profile_id
   and p.first_name ilike 'lebone%' and p.last_name ilike 'sebolai%'
   and b.credit_id is null
   and b.booked_by = b.profile_id
   and b.created_at >= '2026-12-09' and b.created_at < '2026-12-10'
   and coalesce(b.payment_method::text, '') not in ('free', 'flow_points');

-- Check: staff who booked themselves with no pass, for classes from today on (Lebone should show
-- as unpaid = true; anyone else is listed so you can decide, nothing else is changed).
select p.first_name || ' ' || p.last_name as staff_member,
       c.name as class_name,
       (c.starts_at at time zone 'Africa/Johannesburg')::timestamp(0) as class_time,
       b.unpaid
from public.bookings b
join public.profiles p on p.id = b.profile_id
join public.classes c on c.id = b.class_id
where b.booked_by = b.profile_id
  and b.credit_id is null
  and b.status::text in ('confirmed', 'attended')
  and coalesce(b.payment_method::text, '') not in ('free', 'flow_points')
  and c.starts_at >= date_trunc('day', now() at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg'
order by c.starts_at;
