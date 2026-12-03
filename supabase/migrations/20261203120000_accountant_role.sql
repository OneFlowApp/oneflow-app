-- Accountant: a view-only role for the studio's accountants. They can open Reports and
-- Transactions, read the figures and download the CSVs. They can't change, refund, load,
-- email or edit anything: they get read access only (no insert/update/delete rights added).
-- Give it from Admin -> Staff (role Accountant).

alter type public.user_role add value if not exists 'accountant';

create or replace function public.is_accountant()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and (p.role::text = 'accountant' or 'accountant' = any (coalesce(p.secondary_roles, '{}'::text[])))
  );
$$;
grant execute on function public.is_accountant() to authenticated;

-- Read-only access to the tables Reports and Transactions use.
do $$
declare
  t text;
begin
  foreach t in array array[
    'user_credits', 'bookings', 'classes', 'profiles', 'products', 'guides', 'offline_revenue',
    'credit_access_upgrades', 'member_fees', 'pack_gifts', 'class_types', 'promotions',
    'guide_invoices', 'class_reviews', 'waitlist_entries'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists accountant_read on public.%I', t);
      execute format(
        'create policy accountant_read on public.%I for select to authenticated using (public.is_accountant())', t);
    end if;
  end loop;
end $$;
