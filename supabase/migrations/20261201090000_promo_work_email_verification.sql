-- Corporate promo codes: verified by work email.
--   promotions.verify_email_domains: e.g. {vetsak.com}. Empty = a normal code.
--   A member using a corporate code enters a work email at one of those domains, gets a 6-digit code
--   by email (promo-verify function), and types it in. Then promo_verifications holds a row for them
--   and the discount applies at checkout, for as long as the code runs. One work email can verify
--   one account per code, so an employee can't verify friends' accounts.

alter table public.promotions add column if not exists verify_email_domains text[] not null default '{}';

create table if not exists public.promo_verifications (
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  verified_at timestamptz not null default now(),
  primary key (promotion_id, profile_id)
);
create unique index if not exists promo_verifications_one_email
  on public.promo_verifications (promotion_id, lower(email));
alter table public.promo_verifications enable row level security;
drop policy if exists promo_verifications_read on public.promo_verifications;
create policy promo_verifications_read on public.promo_verifications for select to authenticated
  using (profile_id = auth.uid() or public.has_any_role(array['director']));
grant select on public.promo_verifications to authenticated;
grant all on public.promo_verifications to service_role;

create table if not exists public.promo_verification_codes (
  id uuid primary key default gen_random_uuid(),
  promotion_id uuid not null references public.promotions(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists promo_verification_codes_lookup
  on public.promo_verification_codes (profile_id, promotion_id, created_at desc);
alter table public.promo_verification_codes enable row level security;
grant all on public.promo_verification_codes to service_role;
