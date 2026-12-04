-- Proposed for the internal Fleet. Apply only after review.
begin;
create table public.fleet_vehicle_acquisitions (
  vehicle_id uuid not null,
  revision integer not null check (revision > 0),
  purchased_on date check (isfinite(purchased_on)),
  price_cents bigint check (price_cents between 0 and 9007199254740991),
  purchase_km bigint check (purchase_km between 0 and 9007199254740991),
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (vehicle_id, revision),
  check (num_nonnulls(purchased_on, price_cents, purchase_km) > 0)
);

alter table public.fleet_vehicle_acquisitions enable row level security;
revoke all on public.fleet_vehicle_acquisitions from public, anon, authenticated;
grant select on public.fleet_vehicle_acquisitions to authenticated;
grant insert (vehicle_id, revision, purchased_on, price_cents, purchase_km, recorded_by)
  on public.fleet_vehicle_acquisitions to authenticated;

create policy acquisition_read on public.fleet_vehicle_acquisitions for select to authenticated using (
  exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and status = 'Ativo')
  and exists (select 1 from public.vehicles where id = fleet_vehicle_acquisitions.vehicle_id)
);
create policy acquisition_write on public.fleet_vehicle_acquisitions for insert to authenticated with check (
  recorded_by = auth.uid()
  and exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and status = 'Ativo')
  and exists (select 1 from public.vehicles where id = fleet_vehicle_acquisitions.vehicle_id)
);

create function public.fleet_check_acquisition_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.revision <> (select coalesce(max(revision), 0) + 1 from public.fleet_vehicle_acquisitions
                       where vehicle_id = new.vehicle_id) then
    raise exception 'A ficha de aquisição mudou. Consulte a versão atual.' using errcode = '40001';
  end if;
  return new;
end;
$$;
create trigger fleet_check_acquisition_revision before insert on public.fleet_vehicle_acquisitions
for each row execute function public.fleet_check_acquisition_revision();
revoke all on function public.fleet_check_acquisition_revision() from public, anon, authenticated;
commit;
