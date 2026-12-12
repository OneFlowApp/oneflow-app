-- A pause paid for after its chosen start date (e.g. payment went through a day late) now starts
-- on the day it's paid, and keeps its full length. Before, it stayed on the old dates, so part of
-- the pause had already passed by the time it began.

create or replace function public.activate_credit_pause(p_pause_id uuid, p_payment_id text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  p public.credit_pauses;
  v_days int;
  v_today date := (now() at time zone 'Africa/Johannesburg')::date;
  v_shift int := 0;
begin
  select * into p from public.credit_pauses where id = p_pause_id for update;
  if p.id is null or p.status <> 'pending_payment' then return; end if;
  -- Already paused once (e.g. two payments for the same pass): keep the first, record this one.
  if exists (select 1 from public.credit_pauses x where x.purchase_key = p.purchase_key and x.status = 'active') then
    update public.credit_pauses
       set status = 'cancelled', cancelled_at = now(), yoco_payment_id = p_payment_id
     where id = p.id;
    return;
  end if;
  if p.starts_on < v_today then
    v_shift := v_today - p.starts_on;
  end if;
  v_days := p.weeks * 7;
  update public.user_credits
     set expires_at = expires_at + make_interval(days => v_days)
   where id in (select public._purchase_credit_ids(p.credit_id))
     and expires_at is not null;
  update public.credit_pauses
     set status = 'active', paid_at = now(), yoco_payment_id = p_payment_id, days_added = v_days,
         starts_on = starts_on + v_shift, ends_on = ends_on + v_shift
   where id = p.id;
end;
$$;

revoke all on function public.activate_credit_pause(uuid, text) from public, anon, authenticated;

-- Check: should say "moves late pauses".
select case when prosrc like '%v_shift%' then 'moves late pauses' else 'old version' end as pause_activation
from pg_proc where proname = 'activate_credit_pause';
