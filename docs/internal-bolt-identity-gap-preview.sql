-- Read-only gap evidence, not an instruction to assign or create records.
-- Repeated missing external IDs are grouped internally; only counts leave SQL.
-- Historical witnesses and plate similarities are for review, never automatic mapping.
with missing as (
  select 'driver' as kind,platform_driver_uuid as external_id,count(*) as trips
  from public.platform_trip_records r
  where platform='bolt' and driver_id is null
    and nullif(btrim(platform_driver_uuid),'') is not null
    and not exists(select 1 from public.drivers d where d.bolt_driver_uuid=r.platform_driver_uuid)
  group by platform_driver_uuid
  union all
  select 'vehicle',platform_vehicle_uuid,count(*)
  from public.platform_trip_records r
  where platform='bolt' and vehicle_id is null
    and nullif(btrim(platform_vehicle_uuid),'') is not null
    and not exists(select 1 from public.vehicles v where v.bolt_vehicle_uuid=r.platform_vehicle_uuid)
  group by platform_vehicle_uuid
), historical as (
  select m.*,
    case when kind='driver' then (
      select count(distinct r.driver_id) from public.platform_trip_records r
      where r.platform='bolt' and r.platform_driver_uuid=m.external_id and r.driver_id is not null
    ) else (
      select count(distinct r.vehicle_id) from public.platform_trip_records r
      where r.platform='bolt' and r.platform_vehicle_uuid=m.external_id and r.vehicle_id is not null
    ) end as witnesses
  from missing m
), plates as (
  select r.platform_vehicle_uuid as external_id,
         nullif(regexp_replace(upper(r.vehicle_plate),'[^A-Z0-9]','','g'),'') as plate_key,
         count(*) as trips
  from public.platform_trip_records r
  join missing m on m.kind='vehicle' and m.external_id=r.platform_vehicle_uuid
  where r.platform='bolt' and r.vehicle_id is null
  group by 1,2
), plate_matches as (
  select p.*,
    (select count(*) from public.vehicles v
      where nullif(regexp_replace(upper(v.plate),'[^A-Z0-9]','','g'),'')=p.plate_key) as matches,
    (select count(*) from public.vehicles v
      where nullif(regexp_replace(upper(v.plate),'[^A-Z0-9]','','g'),'')=p.plate_key
      and nullif(btrim(v.bolt_vehicle_uuid),'') is null) as no_external_id
  from plates p
), plate_evidence as (
  select *,case when plate_key is null then 'no_plate'
    when matches=0 then 'no_local_plate'
    when matches>1 then 'ambiguous_plate'
    when no_external_id=1 then 'unique_plate_without_bolt_id'
    else 'unique_plate_with_other_bolt_id' end as evidence
  from plate_matches
)
select 'historical_witness' as check_type,kind,
  case when witnesses=0 then 'none' when witnesses=1 then 'unique' else 'conflict' end as evidence,
  count(*) as identifier_groups,sum(trips) as trips
from historical group by 1,2,3
union all
select 'plate_comparison','vehicle',evidence,count(*),sum(trips)
from plate_evidence group by 1,2,3
order by 1,2,3;
