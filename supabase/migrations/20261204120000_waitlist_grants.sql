-- Joining a waitlist failed with "permission denied for table waitlist_entries": signed-in users
-- had no table rights on it (the waitlist rules decide which rows they may see or change, but
-- the table itself still has to be open to them). Grant the rights; the rules stay as they are.

grant select, insert, update on public.waitlist_entries to authenticated;
grant all on public.waitlist_entries to service_role;

-- Check: should list SELECT, INSERT, UPDATE for authenticated.
select grantee, string_agg(privilege_type, ', ' order by privilege_type) as rights
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'waitlist_entries' and grantee in ('authenticated', 'service_role')
group by grantee;
