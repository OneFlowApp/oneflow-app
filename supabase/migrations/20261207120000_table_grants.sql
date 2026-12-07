-- Some tables were created without table rights, so the database refused before any row rules
-- ran. That broke joining a waitlist (fixed 4 Dec) and paying for a pass pause: the payment
-- function couldn't read credit_pauses, so Vimbai got "not allowed" (403) on 6 Dec.
--
-- 1. The server functions (payments, webhooks, emails, scheduled jobs) get full rights on every
--    public table. That role is only ever used on the server, never in the app.
-- 2. Signed-in users get read rights on the two tables the app reads that were closed:
--    credit_pauses (pauses on Me and in the payment flow) and credit_access_upgrades (both-studio
--    upgrades in Reports and profiles). Their existing row rules still decide who sees which rows.
--    Every other closed table isn't used by the app and stays closed.
-- 3. New tables get server rights automatically from now on.

do $$
declare
  t record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('grant all on public.%I to service_role', t.relname);
  end loop;
end $$;

grant usage, select on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

grant select on public.credit_pauses to authenticated;
grant select on public.credit_access_upgrades to authenticated;

-- Check: should list credit_pauses and credit_access_upgrades, both columns true.
select c.relname as table_name,
       has_table_privilege('authenticated', c.oid, 'select') as members_can_read,
       has_table_privilege('service_role', c.oid, 'select') as payment_functions_can_read
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('credit_pauses', 'credit_access_upgrades')
order by 1;
