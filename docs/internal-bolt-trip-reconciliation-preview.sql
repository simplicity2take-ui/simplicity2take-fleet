-- Read-only aggregate reconciliation of incomplete Bolt v2 trips.
-- No names, plates, UUIDs, trip references or record contents are returned.
-- Exact external IDs only; no matching by current assignment, name, or plate.
-- Counts indicate candidates for review, not authorization to update history.
with driver_map as (
  select bolt_driver_uuid as external_id, count(*) as matches,
         (array_agg(id order by id))[1] as candidate_id
  from public.drivers
  where nullif(btrim(bolt_driver_uuid),'') is not null
    and bolt_driver_uuid=btrim(bolt_driver_uuid)
  group by bolt_driver_uuid
), vehicle_map as (
  select bolt_vehicle_uuid as external_id, count(*) as matches,
         (array_agg(id order by id))[1] as candidate_id
  from public.vehicles
  where nullif(btrim(bolt_vehicle_uuid),'') is not null
    and bolt_vehicle_uuid=btrim(bolt_vehicle_uuid)
  group by bolt_vehicle_uuid
), incomplete as (
  select r.driver_id,r.vehicle_id,r.platform_driver_uuid,r.platform_vehicle_uuid,
         r.vehicle_plate,r.created_at,
         coalesce(d.matches,0) as driver_matches,d.candidate_id as driver_candidate,
         coalesce(v.matches,0) as vehicle_matches,v.candidate_id as vehicle_candidate,
         cv.plate as candidate_plate
  from public.platform_trip_records r
  left join driver_map d on d.external_id=r.platform_driver_uuid
  left join vehicle_map v on v.external_id=r.platform_vehicle_uuid
  left join public.vehicles cv on cv.id=v.candidate_id and v.matches=1
  where r.platform='bolt' and (r.driver_id is null or r.vehicle_id is null)
), classified as (
  select *,
    case
      when nullif(btrim(platform_driver_uuid),'') is null then 'missing_external_id'
      when platform_driver_uuid<>btrim(platform_driver_uuid) then 'invalid_external_id'
      when driver_matches=0 then 'unknown_external_id'
      when driver_matches>1 then 'ambiguous_external_id'
      when driver_id is not null and driver_id<>driver_candidate then 'conflicting_existing_id'
      when driver_id is null then 'exact_candidate'
      else 'confirmed_existing'
    end as driver_state,
    case
      when nullif(btrim(platform_vehicle_uuid),'') is null then 'missing_external_id'
      when platform_vehicle_uuid<>btrim(platform_vehicle_uuid) then 'invalid_external_id'
      when vehicle_matches=0 then 'unknown_external_id'
      when vehicle_matches>1 then 'ambiguous_external_id'
      when vehicle_id is not null and vehicle_id<>vehicle_candidate then 'conflicting_existing_id'
      when nullif(btrim(vehicle_plate),'') is not null and
        (nullif(regexp_replace(upper(vehicle_plate),'[^A-Z0-9]','','g'),'') is null
          or regexp_replace(upper(vehicle_plate),'[^A-Z0-9]','','g') is distinct from
             nullif(regexp_replace(upper(candidate_plate),'[^A-Z0-9]','','g'),'')) then 'conflicting_plate'
      when vehicle_id is null then 'exact_candidate'
      else 'confirmed_existing'
    end as vehicle_state
  from incomplete
)
select case
         when driver_state in ('exact_candidate','confirmed_existing')
          and vehicle_state in ('exact_candidate','confirmed_existing')
         then 'exact_pair_for_review'
         else 'manual_review'
       end as resolution,
       driver_state,vehicle_state,
       count(*) as trips,
       count(*) filter(where created_at>=now()-interval '24 hours') as recent_24h
from classified
group by 1,2,3
order by 1,2,3;
