-- Free and comp classes (26 Dec): the cancellation policy applies in full.
-- 1. Late cancel (within the late window, normally 2 hours): late cancellation fee, and no booking
--    until it is paid.
-- 2. No-show: no-show fee, and no booking until it is paid.
-- Free booking = a free class (payment_method 'free') or the free first class ('welcome_comp').
-- Not staff, and not the automatic free Wellzone after a class ('comp_wellzone').

create or replace function public.is_free_booking(p_booking_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select (b.payment_method::text = 'free' or coalesce(uc.yoco_payment_id, '') = 'welcome_comp')
       and coalesce(uc.yoco_payment_id, '') <> 'comp_wellzone'
       and not exists (select 1 from public.comp_wellzone_grants g where g.booking_id = b.id)
       and not public.is_staff_profile(b.profile_id)
    from public.bookings b
    left join public.user_credits uc on uc.id = b.credit_id
    where b.id = p_booking_id
  ), false);
$$;
revoke all on function public.is_free_booking(uuid) from public, anon;
grant execute on function public.is_free_booking(uuid) to authenticated, service_role;

create or replace function public.cancel_my_booking(
  p_booking_id uuid,
  p_reason text default 'customer_cancelled',
  p_waive_late_fee boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_staff boolean;
  v_profile uuid; v_status text; v_starts timestamptz; v_credit uuid; v_unlimited boolean;
  v_minutes numeric; v_late_window numeric; v_loss_window numeric;
  v_late boolean := false; v_fee numeric := 0; v_held boolean := false; v_block boolean := false;
  v_lost boolean := false; v_waive boolean;
begin
  if v_uid is null then raise exception 'Please sign in'; end if;
  v_staff := public.has_any_role(array['director', 'management', 'team', 'front_desk', 'guide', 'boh']);

  select b.profile_id, b.status::text, c.starts_at, b.credit_id
    into v_profile, v_status, v_starts, v_credit
  from public.bookings b join public.classes c on c.id = b.class_id
  where b.id = p_booking_id
  for update of b;

  if not found then raise exception 'Booking not found'; end if;
  if not v_staff and v_profile is distinct from v_uid then raise exception 'You can only cancel your own bookings'; end if;
  if v_status = 'cancelled' then raise exception 'Booking already cancelled'; end if;

  select coalesce(is_unlimited, false) into v_unlimited from public.user_credits where id = v_credit;
  v_unlimited := coalesce(v_unlimited, false);
  v_minutes := extract(epoch from (v_starts - now())) / 60;
  v_late_window := public.studio_setting_num('late_cancel_window_minutes', 120);
  v_loss_window := public.studio_setting_num('credit_loss_window_minutes', 60);
  v_waive := v_staff and coalesce(p_waive_late_fee, false);

  if v_minutes <= v_late_window and not v_waive then
    v_late := true;
    if public.is_free_booking(p_booking_id) then
      -- Free and comp classes: late fee, no booking until it is paid (the free spot is gone).
      v_fee := public.studio_setting_num('late_cancel_fee_zar', 100);
      v_block := true;
    elsif v_unlimited then
      -- Membership: late fee, no booking until it is paid.
      v_fee := public.studio_setting_num('late_cancel_fee_zar', 100);
      v_block := true;
    elsif v_minutes > v_loss_window then
      -- Credit pack, between the two windows: late fee; credit held until paid in time.
      v_fee := public.studio_setting_num('late_cancel_fee_zar', 100);
      v_held := v_credit is not null;
    else
      -- Credit pack, inside the last window: credit lost, no fee.
      v_lost := true;
    end if;
  end if;

  update public.bookings
  set status = 'cancelled',
      cancelled_at = now(),
      cancellation_reason = case when v_staff then coalesce(p_reason, 'customer_cancelled') else 'customer_cancelled' end,
      late_cancel = v_late
  where id = p_booking_id;

  if v_fee > 0 then
    insert into public.member_fees (profile_id, booking_id, credit_id, kind, amount_zar, credit_held, blocks_booking, due_by)
    values (v_profile, p_booking_id, case when v_held then v_credit end, 'late_cancel', v_fee, v_held, v_block,
            case when v_held then now() + make_interval(hours => public.studio_setting_num('late_fee_pay_hours', 24)::int) end);
  end if;

  return jsonb_build_object(
    'late_cancel', v_late, 'late_fee_applied', v_fee > 0, 'fee_zar', v_fee,
    'credit_held', v_held, 'credit_lost', v_lost, 'booking_blocked', v_block);
end $$;
grant execute on function public.cancel_my_booking(uuid, text, boolean) to authenticated;

create or replace function public.process_member_fees()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_expired integer; v_noshows integer := 0; b record; v_fee numeric;
begin
  update public.member_fees set status = 'expired'
  where status = 'unpaid' and credit_held and due_by is not null and due_by < now();
  get diagnostics v_expired = row_count;

  v_fee := public.studio_setting_num('no_show_fee_zar', 200);
  for b in
    select bk.id, bk.profile_id, bk.credit_id, coalesce(uc.is_unlimited, false) as unlimited
    from public.bookings bk
    join public.classes c on c.id = bk.class_id
    left join public.user_credits uc on uc.id = bk.credit_id
    where bk.status::text = 'confirmed'
      and not coalesce(bk.checked_in, false)
      and bk.no_show_checked_at is null
      and not coalesce(c.is_cancelled, false)
      and coalesce(c.ends_at, c.starts_at + interval '1 hour') < now()
      and c.starts_at > now() - interval '7 days'
    for update of bk
  loop
    update public.bookings set no_show = true, no_show_checked_at = now() where id = b.id;
    -- Credit packs and drop-ins: the credit was used at booking, so it is simply lost.
    -- Memberships: no-show fee, no booking until it is paid.
    -- Free and comp classes: no-show fee too, no booking until it is paid.
    if (b.unlimited or public.is_free_booking(b.id)) and v_fee > 0 then
      insert into public.member_fees (profile_id, booking_id, kind, amount_zar, blocks_booking)
      values (b.profile_id, b.id, 'no_show', v_fee, true);
    end if;
    v_noshows := v_noshows + 1;
  end loop;

  return jsonb_build_object('expired', v_expired, 'no_shows', v_noshows);
end $$;
revoke all on function public.process_member_fees() from public, anon, authenticated;

-- Check: the fees free bookings will use.
select key as setting, value from public.studio_settings
where key in ('late_cancel_fee_zar', 'no_show_fee_zar', 'late_cancel_window_minutes')
order by key;
