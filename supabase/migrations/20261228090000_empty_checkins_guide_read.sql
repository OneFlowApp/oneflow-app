-- Guides can always see "Teacher stayed / Teacher left" for their own classes, even if their
-- profile doesn't carry the guide role. Before, such guides saw no "left" marks, so those classes
-- went onto their invoice and were added to the total.
drop policy if exists empty_class_checkins_own_class_read on public.empty_class_checkins;
create policy empty_class_checkins_own_class_read on public.empty_class_checkins
  for select to authenticated
  using (exists (
    select 1
    from public.classes c
    join public.guides g on g.id = c.guide_id
    where c.id = empty_class_checkins.class_id
      and g.profile_id = auth.uid()
  ));

-- Check: pending invoices that still include a "Teacher left" class (Approve now takes them off).
select coalesce(p.first_name || ' ' || p.last_name, '?') as guide,
       i.total_amount as submitted_total,
       count(*) as teacher_left_classes,
       sum(coalesce((li->>'rate_zar')::numeric, 0)) as to_take_off
from public.guide_invoices i
cross join lateral jsonb_array_elements(i.line_items) li
join public.empty_class_checkins e on e.class_id::text = li->>'class_id' and e.outcome = 'left'
left join public.profiles p on p.id = i.guide_id
where i.status = 'pending'
group by 1, 2
order by 1;
