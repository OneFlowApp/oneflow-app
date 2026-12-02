-- A no-show fee is charged an hour after a class if the member wasn't checked in. If the desk checks
-- them in afterwards (they did come), the booking is no longer a no-show and the unpaid fee is waived
-- automatically, so they aren't blocked from booking.
-- Also fixes the fees already charged this way: unpaid no-show fees on bookings now marked attended.

create or replace function public.clear_noshow_on_checkin()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status::text = 'attended' and old.status::text is distinct from 'attended' then
    new.no_show := false;
    update public.member_fees
       set status = 'waived', waived_by = auth.uid()
     where booking_id = new.id and kind = 'no_show' and status = 'unpaid';
  end if;
  return new;
end;
$$;

drop trigger if exists ac_clear_noshow_on_checkin on public.bookings;
create trigger ac_clear_noshow_on_checkin before update of status on public.bookings
  for each row execute function public.clear_noshow_on_checkin();

-- Fees already charged to people who were checked in later.
with fixed as (
  update public.member_fees f
     set status = 'waived'
    from public.bookings b
   where b.id = f.booking_id
     and f.kind = 'no_show' and f.status = 'unpaid'
     and b.status::text = 'attended'
  returning f.profile_id, f.amount_zar, b.class_id
)
select p.first_name || ' ' || coalesce(p.last_name, '') as member,
       c.name as class,
       to_char(c.starts_at at time zone 'Africa/Johannesburg', 'Dy DD Mon HH24:MI') as class_time,
       fixed.amount_zar as fee_waived
from fixed
join public.profiles p on p.id = fixed.profile_id
join public.classes c on c.id = fixed.class_id
order by c.starts_at;
