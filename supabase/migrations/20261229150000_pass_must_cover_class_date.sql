-- 29 Dec: a pass can only be used for classes up to its end date.
-- Before, a pass valid today could be used to book classes after it ends (e.g. a pass ending
-- 5 Jan booking a class on 10 Jan). Now the booking is refused with a clear message, for members
-- and staff alike. Existing future bookings are listed by the check below, not changed.

create or replace function public.guard_pass_covers_class_date()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_expires timestamptz;
  v_starts timestamptz;
  v_name text;
begin
  if new.credit_id is null or new.status::text not in ('confirmed', 'attended') then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.credit_id is not distinct from old.credit_id
     and new.class_id is not distinct from old.class_id then
    return new;
  end if;
  select uc.expires_at, uc.product_name into v_expires, v_name
    from public.user_credits uc where uc.id = new.credit_id;
  select c.starts_at into v_starts from public.classes c where c.id = new.class_id;
  -- Compared by studio day: a pass that shows "until 14 Jan" covers classes on 14 Jan.
  if v_expires is not null and v_starts is not null
     and (v_starts at time zone 'Africa/Johannesburg')::date > (v_expires at time zone 'Africa/Johannesburg')::date then
    raise exception 'Your % ends on %, so it can''t be used for a class after that date. Please choose another pass or buy a new one.',
      coalesce(v_name, 'pass'),
      to_char(v_expires at time zone 'Africa/Johannesburg', 'FMDD Mon YYYY');
  end if;
  return new;
end;
$$;

drop trigger if exists a_guard_pass_covers_class_date on public.bookings;
create trigger a_guard_pass_covers_class_date
  before insert or update of credit_id, class_id, status on public.bookings
  for each row execute function public.guard_pass_covers_class_date();

-- Check: upcoming bookings already made on a pass that ends before the class.
select p.first_name || ' ' || p.last_name as member,
       c.name as class_name,
       (c.starts_at at time zone 'Africa/Johannesburg')::timestamp(0) as class_time,
       uc.product_name as pass,
       (uc.expires_at at time zone 'Africa/Johannesburg')::timestamp(0) as pass_ends
from public.bookings b
join public.classes c on c.id = b.class_id
join public.user_credits uc on uc.id = b.credit_id
join public.profiles p on p.id = b.profile_id
where b.status::text = 'confirmed'
  and c.starts_at > now()
  and uc.expires_at is not null
  and (c.starts_at at time zone 'Africa/Johannesburg')::date > (uc.expires_at at time zone 'Africa/Johannesburg')::date
order by c.starts_at;
