-- Staff passes are a perk for that person: they can't be gifted, by anyone (directors included).
-- Catches passes in the 'staff' category or named "Staff: ...", even if the product isn't ticked
-- as staff-only.

create or replace function public.block_staff_pass_gifts()
returns trigger
language plpgsql
as $$
begin
  if new.kind = 'transfer' and (
       coalesce(new.product_name, '') ~* '^\s*staff\b'
       or exists (select 1 from public.products p
                  where p.id = new.product_id and (coalesce(p.is_staff_only, false) or p.category = 'staff'))
       or exists (select 1 from jsonb_array_elements(coalesce(new.credit_rows, '[]'::jsonb)) r
                  where r.value->>'category' = 'staff' or coalesce(r.value->>'product_name', '') ~* '^\s*staff\b')
     ) then
    raise exception 'Staff passes can''t be gifted';
  end if;
  return new;
end;
$$;

drop trigger if exists block_staff_pass_gifts on public.pack_gifts;
create trigger block_staff_pass_gifts before insert on public.pack_gifts
  for each row execute function public.block_staff_pass_gifts();
