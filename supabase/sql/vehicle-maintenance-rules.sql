-- Proposed for review. No initial components, schedules or fleet data.
begin;
create table public.fleet_vehicle_maintenance_rules (
  vehicle_id uuid not null,
  component text not null check (component = btrim(component) and component ~ '[^[:space:]]'),
  component_key text generated always as (lower(component)) stored,
  revision integer not null check (revision > 0),
  enabled boolean not null default true,
  inspection_only boolean not null default false,
  interval_km integer check (interval_km > 0),
  interval_days integer check (interval_days > 0),
  warn_km integer check (warn_km is null or (interval_km is not null and warn_km between 0 and interval_km)),
  warn_days integer check (warn_days is null or (interval_days is not null and warn_days between 0 and interval_days)),
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (vehicle_id, component_key, revision),
  check (inspection_only = (interval_km is null and interval_days is null))
);
alter table public.fleet_vehicle_maintenance_rules enable row level security;
revoke all on public.fleet_vehicle_maintenance_rules from public, anon, authenticated;
grant select on public.fleet_vehicle_maintenance_rules to authenticated;
grant insert (vehicle_id,component,revision,enabled,inspection_only,interval_km,interval_days,warn_km,warn_days,recorded_by)
  on public.fleet_vehicle_maintenance_rules to authenticated;

create policy maintenance_rule_admin on public.fleet_vehicle_maintenance_rules
  for all to authenticated using (
    exists (select 1 from public.profiles where id=auth.uid() and role='admin' and status='Ativo')
    and exists (select 1 from public.vehicles where id=fleet_vehicle_maintenance_rules.vehicle_id)
  );

create policy maintenance_rule_author on public.fleet_vehicle_maintenance_rules
  as restrictive for insert to authenticated with check (recorded_by = auth.uid());

create view public.fleet_current_maintenance_rules with (security_invoker = true) as
  select distinct on (vehicle_id, component_key) *
  from public.fleet_vehicle_maintenance_rules order by vehicle_id, component_key, revision desc;
revoke all on public.fleet_current_maintenance_rules from public, anon, authenticated;
grant select on public.fleet_current_maintenance_rules to authenticated;

create function public.fleet_check_maintenance_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.revision <> (select coalesce(max(revision),0)+1 from public.fleet_vehicle_maintenance_rules
                      where vehicle_id=new.vehicle_id and component_key=lower(new.component)) then
    raise exception 'O plano deste componente mudou. Consulte a versão atual.' using errcode='40001';
  end if;
  return new;
end;
$$;
create trigger fleet_check_maintenance_revision before insert on public.fleet_vehicle_maintenance_rules
for each row execute function public.fleet_check_maintenance_revision();
revoke all on function public.fleet_check_maintenance_revision() from public, anon, authenticated;

-- Evaluate the latest visible rule against explicitly supplied observations.
create function public.fleet_assess_maintenance(
  p_vehicle_id uuid, p_component text, p_service_km bigint, p_current_km bigint,
  p_service_date date, p_as_of date
) returns table (revision integer, inspection_only boolean, km_remaining bigint, days_remaining bigint,
                 km_status text, time_status text)
language sql stable security invoker set search_path = '' as $$
  with latest as (
    select * from public.fleet_vehicle_maintenance_rules
    where vehicle_id=p_vehicle_id and component_key=lower(btrim(p_component))
    order by revision desc limit 1
  ), remaining as (
    select r.*,
      case when p_service_km >= 0 and p_current_km >= p_service_km
           then r.interval_km::bigint - (p_current_km - p_service_km) end as km_left,
      case when isfinite(p_service_date) and isfinite(p_as_of) and p_as_of >= p_service_date
           then r.interval_days::bigint - (p_as_of - p_service_date) end as days_left
    from latest r where r.enabled
  )
  select r.revision,r.inspection_only,r.km_left,r.days_left,
    case when r.interval_km is null then 'not_applicable' when r.km_left is null then 'unknown'
         when r.km_left < 0 then 'overdue' when r.km_left = 0 then 'due'
         when r.km_left <= r.warn_km then 'approaching' else 'ok' end,
    case when r.interval_days is null then 'not_applicable' when r.days_left is null then 'unknown'
         when r.days_left < 0 then 'overdue' when r.days_left = 0 then 'due'
         when r.days_left <= r.warn_days then 'approaching' else 'ok' end
  from remaining r
$$;
revoke all on function public.fleet_assess_maintenance(uuid,text,bigint,bigint,date,date) from public, anon;
grant execute on function public.fleet_assess_maintenance(uuid,text,bigint,bigint,date,date) to authenticated;
commit;
