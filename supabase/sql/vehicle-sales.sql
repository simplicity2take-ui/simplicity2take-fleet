-- Proposed for the internal Fleet. Apply only after review.
begin;
create table public.fleet_vehicle_sales (
  vehicle_id uuid not null,
  revision integer not null check (revision > 0),
  sold_on date check (isfinite(sold_on)),
  price_cents bigint check (price_cents between 0 and 9007199254740991),
  sale_km bigint check (sale_km between 0 and 9007199254740991),
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default clock_timestamp(),
  void_reason text,
  check ((void_reason is null and sold_on is not null)
    or (void_reason is not null and length(void_reason) <= 500 and void_reason ~ '[^[:space:]]'
        and sold_on is null and price_cents is null and sale_km is null)),
  primary key (vehicle_id, revision)
);

alter table public.fleet_vehicle_sales enable row level security;
revoke all on public.fleet_vehicle_sales from public, anon, authenticated;
grant select on public.fleet_vehicle_sales to authenticated;
grant insert (vehicle_id, revision, sold_on, price_cents, sale_km, recorded_by, void_reason)
  on public.fleet_vehicle_sales to authenticated;

create policy sale_read on public.fleet_vehicle_sales for select to authenticated using (
  exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and status = 'Ativo')
  and exists (select 1 from public.vehicles where id = fleet_vehicle_sales.vehicle_id)
);
create policy sale_write on public.fleet_vehicle_sales for insert to authenticated with check (
  recorded_by = auth.uid()
  and exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and status = 'Ativo')
  and exists (select 1 from public.vehicles where id = fleet_vehicle_sales.vehicle_id)
);

create function public.fleet_check_sale_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.sold_on > (statement_timestamp() at time zone 'Europe/Lisbon')::date then
    raise exception 'A venda tem de ter ocorrido.' using errcode = '23514';
  end if;
  if new.revision <> (select coalesce(max(revision), 0) + 1 from public.fleet_vehicle_sales
                       where vehicle_id = new.vehicle_id) then
    raise exception 'A ficha de venda mudou. Consulte a versão atual.' using errcode = '40001';
  end if;
  if new.void_reason is not null and not exists (
    select 1 from public.fleet_vehicle_sales
    where vehicle_id = new.vehicle_id and revision = new.revision - 1 and void_reason is null
  ) then
    raise exception 'Só pode anular um registo de venda existente.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger fleet_check_sale_revision before insert on public.fleet_vehicle_sales
for each row execute function public.fleet_check_sale_revision();
revoke all on function public.fleet_check_sale_revision() from public, anon, authenticated;
commit;
