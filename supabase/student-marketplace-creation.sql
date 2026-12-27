-- Allow student accounts to submit marketplace items for administrator review.

begin;

drop policy if exists "Users can create marketplace items" on public.marketplace_items;
create policy "Users can create marketplace items"
  on public.marketplace_items for insert
  to authenticated
  with check (
    seller_id = auth.uid()
    and public.has_active_account_access()
    and status = 'pending'
    and (
      public.is_admin()
      or exists (
        select 1
        from public.profiles profile
        where profile.id = auth.uid()
          and profile.role = 'student'
      )
      or public.has_provider_listing_access('marketplace')
    )
  );

drop policy if exists "Owners can update marketplace items" on public.marketplace_items;
create policy "Owners can update marketplace items"
  on public.marketplace_items for update
  to authenticated
  using (
    (
      seller_id = auth.uid()
      and public.has_active_account_access()
      and exists (
        select 1
        from public.profiles profile
        where profile.id = auth.uid()
          and (profile.role = 'student' or profile.role = 'provider')
      )
    )
    or public.is_admin()
  )
  with check (
    (
      seller_id = auth.uid()
      and public.has_active_account_access()
      and exists (
        select 1
        from public.profiles profile
        where profile.id = auth.uid()
          and (profile.role = 'student' or profile.role = 'provider')
      )
    )
    or public.is_admin()
  );

commit;
