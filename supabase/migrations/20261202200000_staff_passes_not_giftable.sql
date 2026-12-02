-- Team members (directors included) can't gift their own passes, and staff passes can't be gifted
-- by anyone. Promo passes for clients are loaded from the admin side instead.
-- Catches passes in the 'staff' category or named "Staff: ...", even if the product isn't ticked
-- as staff-only.

create or replace function public.block_staff_pass_gifts()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.kind = 'transfer' and public.is_staff_profile(new.buyer_id) then
    raise exception 'Team members can''t gift their own passes. Load a promo pass for the client in the admin instead.';
  end if;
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
