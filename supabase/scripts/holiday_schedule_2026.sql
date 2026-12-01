-- Longkloof holiday schedule, 16 Dec 2026 - 10 Jan 2027 (Mat Room + Reformer Room). Wellzone untouched.
-- From "Hol Schedule '26 Draft 3" (LK Sched. + LK Reformer).
--   1. A regular class already at the same time and room becomes the holiday class. Bookings stay.
--   2. Other regular Mat Room / Reformer Room classes in the window with NO bookings are cancelled.
--      Ones WITH bookings are left for you to cancel in Admin -> Schedule (that sends the refund + email).
--   3. The remaining holiday classes are created.
--   OPEN or unconfirmed slots go in with no guide (TBC); unconfirmed Reformer slots as Pilates Flow.
--   Everything is logged in holiday_load_log (batch 'holiday-2026') so it can be undone.

begin;

create table if not exists public.holiday_load_log (
  id bigserial primary key,
  batch text not null,
  class_id uuid not null,
  action text not null,
  previous jsonb,
  created_at timestamptz not null default now()
);
alter table public.holiday_load_log enable row level security;

create temp table hol (starts_at timestamptz, room text, name text, gkey text) on commit drop;
insert into hol values
  ('2026-12-16 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Roch'),
  ('2026-12-16 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Tara'),
  ('2026-12-17 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Cam'),
  ('2026-12-17 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lara'),
  ('2026-12-17 17:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'George'),
  ('2026-12-18 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Stella'),
  ('2026-12-18 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Georgina'),
  ('2026-12-18 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2026-12-19 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Reece'),
  ('2026-12-19 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Darja'),
  ('2026-12-20 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Stella'),
  ('2026-12-20 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-21 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Mel'),
  ('2026-12-21 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Keshi'),
  ('2026-12-21 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lara'),
  ('2026-12-21 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-22 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Cam'),
  ('2026-12-22 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-22 17:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2026-12-23 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Stella'),
  ('2026-12-23 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Roch'),
  ('2026-12-23 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Darja'),
  ('2026-12-23 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-24 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Cam'),
  ('2026-12-24 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Keshi'),
  ('2026-12-25 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-26 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Jeanae'),
  ('2026-12-26 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Tam'),
  ('2026-12-27 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Tam'),
  ('2026-12-27 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-28 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Stella'),
  ('2026-12-28 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2026-12-28 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2026-12-28 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-29 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Cam'),
  ('2026-12-29 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2026-12-29 17:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2026-12-30 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Stella'),
  ('2026-12-30 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2026-12-30 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2026-12-30 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2026-12-31 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Cam'),
  ('2026-12-31 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2027-01-01 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2027-01-02 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2027-01-02 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Darja'),
  ('2027-01-03 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Tam'),
  ('2027-01-03 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2027-01-03 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Keshi'),
  ('2027-01-04 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'George'),
  ('2027-01-04 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Roch'),
  ('2027-01-04 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2027-01-04 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2027-01-05 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Roch'),
  ('2027-01-05 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Tara'),
  ('2027-01-05 17:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'George'),
  ('2027-01-06 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Tahir'),
  ('2027-01-06 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Roch'),
  ('2027-01-06 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', null),
  ('2027-01-06 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Lebone'),
  ('2027-01-07 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Stella'),
  ('2027-01-07 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Tam'),
  ('2027-01-07 17:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'George'),
  ('2027-01-08 06:00:00+02'::timestamptz, 'Mat Room', 'Sculpt: HIIT', 'Tahir'),
  ('2027-01-08 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Keshi'),
  ('2027-01-08 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Keshi'),
  ('2027-01-09 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: LIIT', 'Mel'),
  ('2027-01-09 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Darja'),
  ('2027-01-10 07:30:00+02'::timestamptz, 'Mat Room', 'Sculpt: Kettle Bell', 'Tam'),
  ('2027-01-10 09:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Jeanae'),
  ('2027-01-10 17:00:00+02'::timestamptz, 'Mat Room', 'Yoga: Power', 'Stacy'),
  ('2026-12-16 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Tam'),
  ('2026-12-16 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Keshi'),
  ('2026-12-17 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Reece'),
  ('2026-12-17 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Jeanae'),
  ('2026-12-17 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Jeanae'),
  ('2026-12-18 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Tam'),
  ('2026-12-18 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Dom'),
  ('2026-12-18 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Jeanae'),
  ('2026-12-19 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Ciara'),
  ('2026-12-19 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Dom'),
  ('2026-12-20 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Tam'),
  ('2026-12-21 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Reece'),
  ('2026-12-21 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Ciara'),
  ('2026-12-22 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Tam'),
  ('2026-12-22 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Jeanae'),
  ('2026-12-22 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Reece'),
  ('2026-12-23 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Jeanae'),
  ('2026-12-23 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Ciara'),
  ('2026-12-23 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Ciara'),
  ('2026-12-24 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Reece'),
  ('2026-12-26 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Ciara'),
  ('2026-12-27 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Tam'),
  ('2026-12-28 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Tam'),
  ('2026-12-28 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', null),
  ('2026-12-29 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Jeanae'),
  ('2026-12-29 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', null),
  ('2026-12-30 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', null),
  ('2026-12-31 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Jeanae'),
  ('2027-01-01 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Tam'),
  ('2027-01-02 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Roch'),
  ('2027-01-03 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Eleni'),
  ('2027-01-04 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Tam'),
  ('2027-01-04 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Eleni'),
  ('2027-01-05 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Tam'),
  ('2027-01-05 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Tam'),
  ('2027-01-05 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Eleni'),
  ('2027-01-06 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Ciara'),
  ('2027-01-06 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Ciara'),
  ('2027-01-06 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Jeanae'),
  ('2027-01-07 07:00:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Tam'),
  ('2027-01-07 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Keshi'),
  ('2027-01-07 17:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Roch'),
  ('2027-01-08 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Jeanae'),
  ('2027-01-08 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: LIIT', 'Tam'),
  ('2027-01-09 08:15:00+02'::timestamptz, 'Reformer Room', 'Reformer: Pilates Flow', 'Ciara'),
  ('2027-01-09 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Roch'),
  ('2027-01-10 09:30:00+02'::timestamptz, 'Reformer Room', 'Reformer: Strength & HIIT', 'Eleni');

create temp table gmap (gkey text, guide_id uuid, guide_name text) on commit drop;
insert into gmap values
  ('Cam',    '4e3399e7-dc04-4ad4-a14d-c183c2254ffe', 'Cam Hilder'),
  ('Ciara',  '7ce94dad-bce2-4340-a022-aa2119dfd147', 'Ciara Cronson'),
  ('Darja',  'bede7f76-03b5-4927-abf6-f7cacc4674b2', 'Darja O'' Donnell'),
  ('Dom',    '053e54ba-5ee0-4b2f-9f2d-c6f58bad032e', 'Dom Borrill'),
  ('Eleni',  '05b843fd-2227-44da-abb9-0e320da83e7b', 'Eleni Labrou'),
  ('George', '568f5a13-407e-43fd-b67f-fd1dff615cdf', 'Georgie Louw'),
  ('Jeanae', '55250d34-b440-4997-8bd2-181278b85c0e', 'Jeanae Dumas'),
  ('Keshi',  '963ae753-bb0e-4698-8867-4ec34262f3c7', 'Keshia Brake'),
  ('Lara',   'ee662612-67c3-43a5-9ed1-6461f10f8b53', 'Lara Roux'),
  ('Lebone', 'c7baf5ff-0d26-40eb-a0a8-339dce75cd93', 'Lebone Sebolai'),
  ('Mel',    'c16c6641-8aa1-4e35-9fc3-fb024a764ef4', 'Melite Vivier'),
  ('Reece',  '1f6175ed-681b-4d40-b7fd-256310ce6f5f', 'Reece Ferreira'),
  ('Roch',   '5ea4bc7a-0543-47be-b2e0-6e8361e88e98', 'Roch Odendaal'),
  ('Stacy',  'b71b15e0-1aa6-4daf-978d-05901d38a1ed', 'Stacy Petersen'),
  ('Stella', '1c6eba59-ee9b-4c1b-b039-805aed6baac1', 'Stella Susan Duvenage'),
  ('Tahir',  'e2ff626e-f220-4e75-877e-d9dca2bdce0b', 'Tahir Anwary'),
  ('Tam',    'ae769978-e207-440c-8f11-8e88fbd8ad5a', 'Tamryn Escalante'),
  ('Tara',   'c59f75ca-d9e9-437e-8248-5cc97a29855c', 'Tara Asher');
-- Georgina Bennet: only if she is set up as a guide; otherwise her class shows as guide TBC.
insert into gmap
  select 'Georgina', g.id, trim(p.first_name || ' ' || coalesce(p.last_name, ''))
  from public.guides g
  join public.profiles p on p.id = g.profile_id
  where p.first_name ilike 'georgina%' and p.last_name ilike 'bennet%'
  limit 1;

-- Class settings (type, capacity, length, description) copied from the latest regular class of each name.
create temp table tpl on commit drop as
  select distinct on (name) *
  from public.classes
  where name in (select distinct name from hol) and not is_cancelled
  order by name, starts_at desc;
do $$
begin
  if (select count(distinct name) from hol) <> (select count(*) from tpl) then
    raise exception 'A class name in the holiday schedule was not found in the app. Nothing was changed.';
  end if;
end $$;

-- 1. Same time + room as an existing class: that class becomes the holiday class (bookings kept).
create temp table matched on commit drop as
  select distinct on (h.starts_at, h.room) c.id as class_id, h.*
  from hol h
  join public.classes c
    on c.starts_at = h.starts_at and c.location::text = h.room and not c.is_cancelled
  order by h.starts_at, h.room, c.booked_count desc nulls last;

insert into public.holiday_load_log (batch, class_id, action, previous)
  select 'holiday-2026', c.id, 'updated', to_jsonb(c)
  from public.classes c join matched m on m.class_id = c.id;

update public.classes c set
  name = m.name,
  class_type = t.class_type,
  class_type_id = t.class_type_id,
  title_override = null,
  credit_covered = t.credit_covered,
  is_free = t.is_free,
  comp_wellzone = t.comp_wellzone,
  capacity = greatest(t.capacity, coalesce(c.booked_count, 0)),
  description = t.description,
  ends_at = m.starts_at + (t.ends_at - t.starts_at),
  guide_id = g.guide_id,
  guide_name = g.guide_name,
  recurring_group_id = null
from matched m
join tpl t on t.name = m.name
left join gmap g on g.gkey = m.gkey
where c.id = m.class_id;

-- 2. Other regular Mat Room / Reformer Room classes in the window: cancel the ones nobody is booked into.
create temp table to_cancel on commit drop as
  select c.id
  from public.classes c
  where c.starts_at >= '2026-12-16 00:00+02' and c.starts_at < '2027-01-11 00:00+02'
    and c.location::text in ('Mat Room', 'Reformer Room')
    and not c.is_cancelled
    and c.id not in (select class_id from matched)
    and not exists (
      select 1 from public.bookings b
      where b.class_id = c.id and b.status in ('confirmed', 'attended')
    );

insert into public.holiday_load_log (batch, class_id, action, previous)
  select 'holiday-2026', c.id, 'cancelled', to_jsonb(c)
  from public.classes c join to_cancel x on x.id = c.id;

update public.classes set is_cancelled = true where id in (select id from to_cancel);

-- 3. Create the rest of the holiday classes.
with ins as (
  insert into public.classes (
    name, class_type, class_type_id, title_override, credit_covered, is_free, comp_wellzone,
    location, starts_at, ends_at, capacity, description, guide_id, guide_name, booked_count, is_cancelled
  )
  select h.name, t.class_type, t.class_type_id, null, t.credit_covered, t.is_free, t.comp_wellzone,
         h.room::public.class_location, h.starts_at, h.starts_at + (t.ends_at - t.starts_at),
         t.capacity, t.description, g.guide_id, g.guide_name, 0, false
  from hol h
  join tpl t on t.name = h.name
  left join gmap g on g.gkey = h.gkey
  where not exists (select 1 from matched m where m.starts_at = h.starts_at and m.room = h.room)
  returning id
)
insert into public.holiday_load_log (batch, class_id, action)
  select 'holiday-2026', id, 'created' from ins;

commit;

-- What happened, and what's left for you:
select 'Done' as what, action as detail, count(*)::text as how_many
from public.holiday_load_log where batch = 'holiday-2026' group by action
union all
select 'Guide TBC', to_char(c.starts_at at time zone 'Africa/Johannesburg', 'Dy DD Mon HH24:MI') || ' ' || c.name, ''
from public.classes c
where c.starts_at >= '2026-12-16 00:00+02' and c.starts_at < '2027-01-11 00:00+02'
  and c.location::text in ('Mat Room', 'Reformer Room') and not c.is_cancelled and c.guide_id is null
union all
select 'Cancel in Admin', to_char(c.starts_at at time zone 'Africa/Johannesburg', 'Dy DD Mon HH24:MI') || ' ' || c.name,
       (select string_agg(p.first_name || ' ' || p.last_name, ', ')
          from public.bookings b join public.profiles p on p.id = b.profile_id
         where b.class_id = c.id and b.status in ('confirmed', 'attended'))
from public.classes c
where c.starts_at >= '2026-12-16 00:00+02' and c.starts_at < '2027-01-11 00:00+02'
  and c.location::text in ('Mat Room', 'Reformer Room') and not c.is_cancelled
  and c.id not in (select class_id from public.holiday_load_log where batch = 'holiday-2026')
order by 1, 2;
