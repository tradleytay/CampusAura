-- Store manual property-owner contact details for listings, especially
-- listings created directly by administrators.
alter table public.accommodations
  add column if not exists owner_name text not null default '',
  add column if not exists owner_phone text not null default '',
  add column if not exists owner_email text not null default '';
