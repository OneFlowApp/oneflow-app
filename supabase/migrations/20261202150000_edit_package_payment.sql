-- Reports -> Longkloof & Green Point members: Edit a package's payment and its both-studio upgrade.
--   Directors and management only. Online (Yoco) payments can't be edited: they're real card payments.
--   Every edit is logged in package_edit_log with what it was before.

create table if not exists public.package_edit_log (
  id bigserial primary key,
  edited_by uuid,
  credit_ids uuid[] not null,
  before jsonb,
  change jsonb,
  created_at timestamptz not null default now()
);
alter table public.package_edit_log enable row level security;
drop policy if exists package_edit_log_read on public.package_edit_log;
create policy package_edit_log_read on public.package_edit_log for select to authenticated
  using (public.has_any_role(array['director', 'management']));
grant select on public.package_edit_log to authenticated;

create or replace function public.edit_package_payment(
  p_credit_ids uuid[],
  p_pass_where text,        -- 'green_point' | 'studio' | 'none' | null (leave as is)
  p_pass_amount numeric,
  p_upgrade_where text,     -- 'green_point' | 'studio' | 'none' | 'remove' | null (leave as is)
  p_upgrade_amount numeric
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_first uuid;
  v_profile uuid;
  v_name text;
  v_before jsonb;
begin
  if not public.has_any_role(array['director', 'management']) then
    raise exception 'Only directors and management can edit payments';
  end if;
  if coalesce(array_length(p_credit_ids, 1), 0) = 0 then raise exception 'Nothing to edit'; end if;

  select jsonb_build_object(
           'credits', (select jsonb_agg(jsonb_build_object('id', id, 'yoco_payment_id', yoco_payment_id,
                         'amount_paid_zar', amount_paid_zar, 'access_scope', access_scope))
                       from public.user_credits where id = any (p_credit_ids)),
           'upgrades', (select jsonb_agg(to_jsonb(u)) from public.credit_access_upgrades u where credit_id = any (p_credit_ids)))
    into v_before;

  select id, profile_id, product_name into v_first, v_profile, v_name
  from public.user_credits where id = any (p_credit_ids) order by created_at, id limit 1;
  if v_first is null then raise exception 'Package not found'; end if;

  if p_pass_where is not null then
    if p_pass_where not in ('green_point', 'studio', 'none') then raise exception 'Choose where the pass was paid'; end if;
    if exists (
      select 1 from public.user_credits
      where id = any (p_credit_ids)
        and coalesce(yoco_payment_id, '') <> ''
        and yoco_payment_id not like 'manual%'
        and yoco_payment_id not in ('welcome_comp', 'comp_wellzone')
    ) then
      raise exception 'This package was paid online through Yoco, so its payment can''t be edited';
    end if;
    if p_pass_where <> 'none' and coalesce(p_pass_amount, 0) < 0 then raise exception 'Enter a valid amount'; end if;
    update public.user_credits
       set yoco_payment_id = case p_pass_where when 'green_point' then 'manual_green_point'
                                               when 'studio' then 'manual_studio'
                                               else 'manual_assignment' end,
           amount_paid_zar = case when id = v_first and p_pass_where <> 'none' then nullif(p_pass_amount, 0) else null end
     where id = any (p_credit_ids);
  end if;

  if p_upgrade_where is not null then
    if p_upgrade_where = 'remove' then
      delete from public.credit_access_upgrades where credit_id = any (p_credit_ids);
      update public.user_credits uc set access_scope = 'longkloof'
        from public.products pr
       where uc.id = any (p_credit_ids) and pr.id = uc.product_id
         and coalesce(pr.access_scope, 'longkloof') <> 'open_access' and pr.name !~* 'seeker';
    elsif p_upgrade_where in ('green_point', 'studio', 'none') then
      if p_upgrade_where <> 'none' and not (coalesce(p_upgrade_amount, 0) > 0) then
        raise exception 'Enter the amount paid for the upgrade';
      end if;
      update public.user_credits set access_scope = 'open_access' where id = any (p_credit_ids);
      if exists (select 1 from public.credit_access_upgrades where credit_id = any (p_credit_ids)) then
        update public.credit_access_upgrades
           set paid_where = p_upgrade_where,
               amount_zar = case when p_upgrade_where = 'none' then 0 else p_upgrade_amount end
         where credit_id = any (p_credit_ids);
      else
        insert into public.credit_access_upgrades (profile_id, credit_id, product_name, paid_where, amount_zar, reference, created_by)
        values (v_profile, v_first, v_name, p_upgrade_where,
                case when p_upgrade_where = 'none' then 0 else p_upgrade_amount end, 'Added in Reports', auth.uid());
      end if;
    else
      raise exception 'Choose how the upgrade was paid';
    end if;
  end if;

  insert into public.package_edit_log (edited_by, credit_ids, before, change)
  values (auth.uid(), p_credit_ids, v_before,
          jsonb_build_object('pass_where', p_pass_where, 'pass_amount', p_pass_amount,
                             'upgrade_where', p_upgrade_where, 'upgrade_amount', p_upgrade_amount));
end;
$$;

revoke all on function public.edit_package_payment(uuid[], text, numeric, text, numeric) from public, anon;
grant execute on function public.edit_package_payment(uuid[], text, numeric, text, numeric) to authenticated;
