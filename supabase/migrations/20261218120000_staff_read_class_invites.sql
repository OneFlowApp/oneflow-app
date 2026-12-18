-- Class lists show "Paid by a friend (invite)" without the friend's name: the app looks up who
-- sent the invite, but only the inviter and the invitee could read invites. Staff can now read
-- them too (read only), so the list says "Paid by <name> (invite)".

drop policy if exists class_invites_select_staff on public.class_invites;
create policy class_invites_select_staff on public.class_invites
  for select to authenticated
  using (public.has_any_role(array['director', 'management', 'front_desk', 'guide', 'boh', 'team']));

-- Check: should list class_invites_select_participants and class_invites_select_staff.
select policyname, cmd
from pg_policies
where schemaname = 'public' and tablename = 'class_invites' and cmd = 'SELECT'
order by policyname;
