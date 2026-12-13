-- Candidate only. Preserve historical trips but require an active authorized
-- profile for every client read, including legacy permissive SELECT policies.
drop policy if exists "s2t internal platform trip read boundary" on public.platform_trip_records;
create policy "s2t internal platform trip read boundary"
on public.platform_trip_records as restrictive for select to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin' and p.status = 'Ativo'
  )
  or (
    exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'driver' and p.status = 'Ativo'
    )
    and exists (
      select 1 from public.drivers d
      where d.id = platform_trip_records.driver_id
        and d.profile_id = (select auth.uid()) and d.status = 'Ativo'
    )
  )
);
drop policy if exists "s2t internal platform activity read boundary" on public.platform_activity_events;
create policy "s2t internal platform activity read boundary"
on public.platform_activity_events as restrictive for select to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin' and p.status = 'Ativo'
  )
  or (
    exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'driver' and p.status = 'Ativo'
    )
    and exists (
      select 1 from public.drivers d
      where d.id = platform_activity_events.driver_id
        and d.profile_id = (select auth.uid()) and d.status = 'Ativo'
    )
  )
);
