-- Internal release candidate: restrict vehicle metadata to the currently
-- assigned active driver or an active administrator. Review in homologation.
-- A restrictive SELECT policy also constrains any legacy permissive readers.
-- It adds no SELECT grants and does not change assignment history.
drop policy if exists "s2t internal vehicle read boundary" on public.vehicles;
create policy "s2t internal vehicle read boundary"
on public.vehicles as restrictive
for select
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin' and p.status = 'Ativo'
  )
  or (
    exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'driver' and p.status = 'Ativo'
    )
    and exists (
      select 1 from public.drivers d
      where d.id = public.s2t_driver_id() and d.status = 'Ativo'
    )
    and exists (
      select 1 from public.vehicle_assignments va
      where va.vehicle_id = vehicles.id
        and va.driver_id = public.s2t_driver_id()
        and coalesce(va.active, true)
        and va.active_from <= (now() at time zone 'Europe/Lisbon')::date
        and (va.active_until is null or va.active_until >= (now() at time zone 'Europe/Lisbon')::date)
    )
  )
);
