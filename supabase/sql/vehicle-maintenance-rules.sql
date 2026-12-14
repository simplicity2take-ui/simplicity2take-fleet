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
  p_vehicle_id uuid, p_component text, p_service_km bigint, p_current_km numeric,
  p_service_date date, p_as_of date
) returns table (revision integer, inspection_only boolean, km_remaining numeric, days_remaining bigint,
                 km_status text, time_status text)
language sql stable security invoker set search_path = '' as $$
  with latest as (
    select * from public.fleet_vehicle_maintenance_rules
    where vehicle_id=p_vehicle_id and component_key=lower(btrim(p_component))
    order by revision desc limit 1
  ), remaining as (
    select r.*,
      case when p_service_km >= 0 and p_current_km >= p_service_km and p_current_km < 'Infinity'::numeric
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
revoke all on function public.fleet_assess_maintenance(uuid,text,bigint,numeric,date,date) from public, anon;
grant execute on function public.fleet_assess_maintenance(uuid,text,bigint,numeric,date,date) to authenticated;

-- Completed work only. Multiple observations on one day have no implied time order.
create table public.fleet_maintenance_services (
  vehicle_id uuid not null,
  component_key text not null,
  rule_revision integer not null,
  performed_on date not null check (isfinite(performed_on) and performed_on <= (now() at time zone 'Europe/Lisbon')::date),
  odometer_km integer check (odometer_km >= 0),
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (vehicle_id, component_key, rule_revision)
    references public.fleet_vehicle_maintenance_rules (vehicle_id, component_key, revision),
  unique nulls not distinct (vehicle_id, component_key, performed_on, odometer_km)
);
create index maintenance_service_vehicle_readings on public.fleet_maintenance_services (vehicle_id,performed_on,odometer_km)
  where odometer_km is not null;
alter table public.fleet_maintenance_services enable row level security;
revoke all on public.fleet_maintenance_services from public, anon, authenticated;
grant select on public.fleet_maintenance_services to authenticated;
grant insert (vehicle_id,component_key,rule_revision,performed_on,odometer_km,recorded_by)
  on public.fleet_maintenance_services to authenticated;
create policy maintenance_service_read on public.fleet_maintenance_services for select to authenticated
  using (exists (select 1 from public.fleet_vehicle_maintenance_rules r
    where r.vehicle_id=fleet_maintenance_services.vehicle_id
      and r.component_key=fleet_maintenance_services.component_key
      and r.revision=fleet_maintenance_services.rule_revision));
create policy maintenance_service_record on public.fleet_maintenance_services for insert to authenticated
  with check (recorded_by=auth.uid() and exists (select 1 from public.fleet_current_maintenance_rules r
    where r.vehicle_id=fleet_maintenance_services.vehicle_id
      and r.component_key=fleet_maintenance_services.component_key
      and r.revision=fleet_maintenance_services.rule_revision and r.enabled));

create function public.fleet_maintenance_status(p_vehicle_id uuid, p_component_key text, p_current_km numeric default null)
returns table (performed_on date, service_km integer, revision integer, km_remaining numeric,
               days_remaining bigint, km_status text, time_status text)
language sql stable security invoker set search_path = '' as $$
  with latest as (
    select s.performed_on,
      case when count(*)=1 then min(s.odometer_km) end as service_km
    from public.fleet_maintenance_services s
    where s.vehicle_id=p_vehicle_id and s.component_key=lower(btrim(p_component_key))
    group by s.performed_on order by s.performed_on desc limit 1
  ), baseline as (
    select l.performed_on, case when not exists (
      select 1 from public.fleet_maintenance_services s
      where s.vehicle_id=p_vehicle_id and (
        (s.performed_on < l.performed_on and s.odometer_km > l.service_km)
        or (s.performed_on > l.performed_on and s.odometer_km < l.service_km)
      )
    ) then l.service_km end as service_km
    from latest l
  )
  select l.performed_on, l.service_km, a.revision, a.km_remaining, a.days_remaining, a.km_status, a.time_status
  from (select 1) anchor left join baseline l on true
  cross join lateral public.fleet_assess_maintenance(
    p_vehicle_id,p_component_key,l.service_km,
    case when not exists (
      select 1 from public.fleet_maintenance_services s where s.vehicle_id=p_vehicle_id
        and s.performed_on < (now() at time zone 'Europe/Lisbon')::date and s.odometer_km > p_current_km
    ) then p_current_km end,
    l.performed_on,(now() at time zone 'Europe/Lisbon')::date
  ) a
$$;
revoke all on function public.fleet_maintenance_status(uuid,text,numeric) from public, anon;
grant execute on function public.fleet_maintenance_status(uuid,text,numeric) to authenticated;

-- The page, its position and the full count share a single snapshot.
create function public.fleet_maintenance_calendar_alerts(p_page integer default 1, p_odometer_km jsonb default null, p_vehicle_id uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with assessed as (
    select r.vehicle_id, r.component, r.component_key, a.time_status, a.days_remaining,
      case when p_odometer_km is null then 'not_applicable' else a.km_status end as km_status, a.km_remaining
    from public.fleet_current_maintenance_rules r
    cross join lateral public.fleet_maintenance_status(r.vehicle_id, r.component_key,
      case when jsonb_typeof(p_odometer_km -> r.vehicle_id::text) = 'number'
           then (p_odometer_km ->> r.vehicle_id::text)::numeric end) a
    where r.enabled and (p_vehicle_id is null or r.vehicle_id = p_vehicle_id)
      and (r.interval_days is not null or (p_odometer_km is not null and r.interval_km is not null))
  ), ranked as (
    select assessed as item, array_position(statuses,time_status) as date_rank,
      array_position(statuses,km_status) as km_rank
    from assessed cross join (values (array['overdue','due','approaching','unknown'])) ranks(statuses)
  ), alerts as (
    select item, least(date_rank,km_rank) as priority,
      case when date_rank = least(date_rank,km_rank) then (item).days_remaining end as sort_days,
      case when km_rank = least(date_rank,km_rank) then (item).km_remaining end as sort_km
    from ranked where date_rank is not null or km_rank is not null
  ), bounds as (
    select total, least(greatest(1,p_page),greatest(1,(total + 9) / 10)) as page
    from (select count(*) as total from alerts) counts
  ), page_items as (
    select * from alerts order by priority, sort_days, sort_km, (item).vehicle_id, (item).component_key
    limit 10 offset (select (page - 1) * 10 from bounds)
  )
  select jsonb_build_object('total',total,'page',page,'items',coalesce(
    (select jsonb_agg(to_jsonb(item) order by priority, sort_days, sort_km, (item).vehicle_id, (item).component_key)
       from page_items),'[]'::jsonb)) from bounds
$$;
revoke all on function public.fleet_maintenance_calendar_alerts(integer,jsonb,uuid) from public, anon;
grant execute on function public.fleet_maintenance_calendar_alerts(integer,jsonb,uuid) to authenticated;

-- Ten visible entries plus one row indicating that an older page exists.
create function public.fleet_maintenance_service_history(
  p_vehicle_id uuid, p_component_key text, p_before_date date default null, p_before_km integer default null
) returns table (performed_on date, odometer_km integer, recorded_at timestamptz, recorded_by uuid, rule_revision integer)
language sql stable security invoker set search_path = '' as $$
  select s.performed_on,s.odometer_km,s.recorded_at,s.recorded_by,s.rule_revision
    from public.fleet_maintenance_services s
   where s.vehicle_id=p_vehicle_id and s.component_key=lower(btrim(p_component_key))
     and (p_before_date is null or (s.performed_on,coalesce(s.odometer_km,-1))
                                 < (p_before_date,coalesce(p_before_km,-1)))
   order by s.performed_on desc,coalesce(s.odometer_km,-1) desc limit 11
$$;
revoke all on function public.fleet_maintenance_service_history(uuid,text,date,integer) from public, anon;
grant execute on function public.fleet_maintenance_service_history(uuid,text,date,integer) to authenticated;
commit;
