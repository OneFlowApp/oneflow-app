-- 31 Dec: the free first class is one-off. If a member cancels that booking (at any time), the
-- class isn't given back. Staff cancelling on their behalf still returns it. Classes the studio
-- cancels are refunded separately, as before.

create or replace function public.refund_credit_on_cancel()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'confirmed' and new.status = 'cancelled' and not coalesce(new.late_cancel, false) then
    -- The free first class is one-off: a member who cancels loses it. Staff cancelling for them
    -- (e.g. fixing a mistake) still gives it back.
    if new.credit_id is not null
       and not (
         exists (select 1 from public.user_credits uc
                 where uc.id = new.credit_id and uc.yoco_payment_id = 'welcome_comp')
         and not public.is_staff_profile(auth.uid())
       ) then
      update public.user_credits
      set credits_remaining = credits_remaining + 1
      where id = new.credit_id and is_unlimited = false;
    end if;
    if new.payment_method = 'flow_points' and coalesce(new.flow_points_used, 0) > 0 then
      update public.profiles
      set flow_points = coalesce(flow_points, 0) + new.flow_points_used
      where id = new.profile_id;
    end if;
  end if;
  return new;
end $$;
