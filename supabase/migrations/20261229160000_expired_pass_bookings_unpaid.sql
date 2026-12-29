-- 29 Dec: upcoming bookings made on a pass that ends before the class become "Not paid yet".
-- 1. The class credit goes back to that pass (counted passes only), so nothing is lost.
-- 2. The booking keeps its spot, shows the red Not paid yet tag, and is paid automatically
--    when the member loads or buys a pass that covers the class date.

with bad as (
  select b.id as booking_id, b.credit_id, coalesce(uc.is_unlimited, false) as unlimited
  from public.bookings b
  join public.classes c on c.id = b.class_id
  join public.user_credits uc on uc.id = b.credit_id
  where b.status::text = 'confirmed'
    and c.starts_at > now()
    and uc.expires_at is not null
    and (c.starts_at at time zone 'Africa/Johannesburg')::date
        > (uc.expires_at at time zone 'Africa/Johannesburg')::date
),
returned as (
  update public.user_credits uc
     set credits_remaining = coalesce(uc.credits_remaining, 0) + x.n
    from (select credit_id, count(*) as n from bad where not unlimited group by credit_id) x
   where uc.id = x.credit_id
  returning uc.id
)
update public.bookings b
   set credit_id = null,
       unpaid = true
  from bad
 where b.id = bad.booking_id;

-- Check: these bookings should now show unpaid = true and no pass.
select p.first_name || ' ' || p.last_name as member,
       c.name as class_name,
       (c.starts_at at time zone 'Africa/Johannesburg')::timestamp(0) as class_time,
       b.unpaid,
       b.credit_id is null as no_pass
from public.bookings b
join public.classes c on c.id = b.class_id
join public.profiles p on p.id = b.profile_id
where b.unpaid and b.credit_id is null and b.status::text = 'confirmed' and c.starts_at > now()
order by c.starts_at;
