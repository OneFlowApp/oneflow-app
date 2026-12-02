-- When a pass is loaded (desk, online or admin), it pays for that member's "Not paid yet" classes.
--   For each unpaid class (oldest first) that the pass covers, while it has credits left:
--   the booking moves onto the pass, one credit comes off (unless unlimited), and the
--   Unpaid tag goes. Classes the pass doesn't cover stay unpaid.

create or replace function public.settle_unpaid_bookings_with_new_pass()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  b record;
  v_left integer := coalesce(new.credits_remaining, 0);
begin
  if new.refunded_at is not null then return new; end if;
  if coalesce(new.category, '') in ('mat_towel', 'cafe', 'staff') then return new; end if;
  if not coalesce(new.is_unlimited, false) and v_left <= 0 then return new; end if;

  for b in
    select bk.id, c.class_type, c.starts_at
    from public.bookings bk
    join public.classes c on c.id = bk.class_id
    where bk.profile_id = new.profile_id
      and bk.unpaid
      and bk.credit_id is null
      and bk.status::text in ('confirmed', 'attended')
      and not c.is_cancelled
      and (new.expires_at is null or c.starts_at <= new.expires_at)
      and (coalesce(array_length(new.allowed_class_types, 1), 0) = 0
           or c.class_type = any (new.allowed_class_types))
    order by c.starts_at
  loop
    exit when not coalesce(new.is_unlimited, false) and v_left <= 0;
    update public.bookings
       set credit_id = new.id,
           payment_method = 'credit',
           unpaid = false,
           paid_at = now(),
           paid_where = 'Pass loaded: ' || coalesce(new.product_name, 'pass'),
           paid_by = auth.uid()
     where id = b.id;
    if not coalesce(new.is_unlimited, false) then
      v_left := v_left - 1;
    end if;
  end loop;

  if not coalesce(new.is_unlimited, false) and v_left <> coalesce(new.credits_remaining, 0) then
    update public.user_credits set credits_remaining = v_left where id = new.id;
  end if;
  return new;
exception when others then
  -- Never stop a pass being loaded because of this.
  raise warning 'settle_unpaid_bookings_with_new_pass: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists zz_settle_unpaid_bookings on public.user_credits;
create trigger zz_settle_unpaid_bookings after insert on public.user_credits
  for each row execute function public.settle_unpaid_bookings_with_new_pass();
