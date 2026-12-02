-- Class list: "Push to Wellzone". Staff book someone from a class into the next Wellzone session
-- with space, starting from 15 minutes before their class ends (and not one that started over
-- 15 minutes ago). How it's paid:
--   'part_of_class' -> free (counts as a free class). Uses up their complimentary Wellzone from a
--                      "+ Wellzone" class if they have one, so it can't be used twice.
--   'package'       -> one credit from their own pass that covers Wellzone (soonest to expire first).
--   'unpaid'        -> Not paid yet (red Unpaid tag), pay later.

create or replace function public.push_to_wellzone(p_booking_id uuid, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  bk record;
  cls record;
  wz record;
  v_from timestamptz;
  v_credit uuid;
  v_new uuid;
begin
  if not public.has_any_role(array['director','management','front_desk','guide','boh','team']) then
    raise exception 'Only studio staff can do this';
  end if;
  if p_mode not in ('part_of_class', 'package', 'unpaid') then
    raise exception 'Choose how the Wellzone is paid';
  end if;

  select id, profile_id, class_id into bk from public.bookings where id = p_booking_id;
  if bk.id is null then raise exception 'Booking not found'; end if;
  select id, starts_at, ends_at into cls from public.classes where id = bk.class_id;

  v_from := greatest(coalesce(cls.ends_at, cls.starts_at + interval '60 minutes') - interval '15 minutes',
                     now() - interval '15 minutes');

  select c.id, c.name, c.starts_at into wz
  from public.classes c
  where c.class_type::text = 'wellzone'
    and not c.is_cancelled
    and not coalesce(c.bookings_closed, false)
    and c.starts_at >= v_from
    and coalesce(c.booked_count, 0) < coalesce(c.capacity, 0)
    and not exists (
      select 1 from public.bookings x
      where x.class_id = c.id and x.profile_id = bk.profile_id and x.status::text in ('confirmed', 'attended')
    )
  order by c.starts_at
  limit 1;
  if wz.id is null then
    raise exception 'No Wellzone session with space after this class';
  end if;

  if p_mode = 'package' then
    select uc.id into v_credit
    from public.user_credits uc
    where uc.profile_id = bk.profile_id
      and uc.refunded_at is null
      and coalesce(uc.yoco_payment_id, '') <> 'comp_wellzone'
      and (uc.expires_at is null or uc.expires_at >= wz.starts_at)
      and (uc.is_unlimited or coalesce(uc.credits_remaining, 0) > 0)
      and (coalesce(array_length(uc.allowed_class_types, 1), 0) = 0 or 'wellzone' = any (uc.allowed_class_types::text[]))
      and coalesce(uc.category, '') not in ('mat_towel', 'cafe')
    order by uc.is_unlimited desc, uc.expires_at nulls last
    limit 1;
    if v_credit is null then
      raise exception 'They have no pass that covers Wellzone. Choose Not paid yet or Part of the class.';
    end if;
    insert into public.bookings (profile_id, class_id, status, payment_method, credit_id, booked_by)
    values (bk.profile_id, wz.id, 'confirmed', 'credit', v_credit, auth.uid())
    returning id into v_new;
  elsif p_mode = 'part_of_class' then
    -- Use up an unused complimentary Wellzone from this class so it can't be booked again.
    delete from public.user_credits uc
     using public.comp_wellzone_grants g
     where g.booking_id = bk.id and uc.id = g.credit_id
       and not exists (select 1 from public.bookings b where b.credit_id = g.credit_id and b.status::text <> 'cancelled');
    insert into public.bookings (profile_id, class_id, status, payment_method, credit_id, booked_by)
    values (bk.profile_id, wz.id, 'confirmed', 'free', null, auth.uid())
    returning id into v_new;
  else
    insert into public.bookings (profile_id, class_id, status, payment_method, credit_id, booked_by, unpaid)
    values (bk.profile_id, wz.id, 'confirmed', 'cash', null, auth.uid(), true)
    returning id into v_new;
  end if;

  return jsonb_build_object('booking_id', v_new, 'class_id', wz.id, 'name', wz.name, 'starts_at', wz.starts_at);
end;
$$;

revoke all on function public.push_to_wellzone(uuid, text) from public, anon;
grant execute on function public.push_to_wellzone(uuid, text) to authenticated;
