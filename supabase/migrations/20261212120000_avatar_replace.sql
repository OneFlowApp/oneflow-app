-- Members could upload a first profile photo but not replace it: the avatars bucket only had an
-- upload (INSERT) rule. Replacing overwrites avatar.jpeg, which needs an UPDATE rule, so it failed
-- with "new row violates row-level security policy" (Zarine Erasmus, 11 Dec, 3 tries).
-- Members may now replace and remove photos in their own folder only.

drop policy if exists "Users can update own avatar" on storage.objects;
create policy "Users can update own avatar" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (auth.uid())::text = (storage.foldername(name))[1])
  with check (bucket_id = 'avatars' and (auth.uid())::text = (storage.foldername(name))[1]);

drop policy if exists "Users can delete own avatar" on storage.objects;
create policy "Users can delete own avatar" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (auth.uid())::text = (storage.foldername(name))[1]);

-- Check: should list the upload, update and delete rules for avatars.
select policyname, cmd
from pg_policies
where schemaname = 'storage' and tablename = 'objects' and policyname ilike '%avatar%'
order by cmd;
