-- Candidate only: read-only aggregate, service role exclusively.
-- Inputs are exact external identifiers from a validated v2 catalogue, not names.
create or replace function public.s2t_preview_bolt_catalogue_gap(p_driver_ids text[],p_vehicle_ids text[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare answer jsonb;
begin
  if current_user <> 'service_role' then raise exception 'Service role required' using errcode='42501'; end if;
  if p_driver_ids is null or p_vehicle_ids is null or
     cardinality(p_driver_ids)>10000 or cardinality(p_vehicle_ids)>10000 or
     cardinality(p_driver_ids)+cardinality(p_vehicle_ids)=0 or
     exists(select 1 from unnest(p_driver_ids||p_vehicle_ids) t(id)
      where id is null or id='' or id<>btrim(id) or length(id)>256) or
     cardinality(p_driver_ids)<>(select count(distinct upper(id)) from unnest(p_driver_ids) t(id)) or
     cardinality(p_vehicle_ids)<>(select count(distinct upper(id)) from unnest(p_vehicle_ids) t(id))
  then raise exception 'Invalid Bolt catalogue identifiers' using errcode='22023'; end if;
  with gaps as (
    select 'driver' as kind,r.platform_driver_uuid as external_id,count(*) as trips
    from public.platform_trip_records r
    where r.platform='bolt' and r.driver_id is null and nullif(btrim(r.platform_driver_uuid),'') is not null
      and not exists(select 1 from public.drivers d where d.bolt_driver_uuid=r.platform_driver_uuid)
    group by r.platform_driver_uuid
    union all
    select 'vehicle',r.platform_vehicle_uuid,count(*)
    from public.platform_trip_records r
    where r.platform='bolt' and r.vehicle_id is null and nullif(btrim(r.platform_vehicle_uuid),'') is not null
      and not exists(select 1 from public.vehicles v where v.bolt_vehicle_uuid=r.platform_vehicle_uuid)
    group by r.platform_vehicle_uuid
  ), classified as (
    select *,case when kind='driver' then external_id=any(p_driver_ids)
      else external_id=any(p_vehicle_ids) end as present
    from gaps
  )
  select jsonb_build_object('driver',jsonb_build_object(
    'missingIdentifiers',count(*) filter(where kind='driver'),
    'presentInCatalogue',count(*) filter(where kind='driver' and present),
    'absentFromCatalogue',count(*) filter(where kind='driver' and not present),
    'tripsWithPresentIdentifier',coalesce(sum(trips) filter(where kind='driver' and present),0),
    'tripsWithAbsentIdentifier',coalesce(sum(trips) filter(where kind='driver' and not present),0)),
    'vehicle',jsonb_build_object(
    'missingIdentifiers',count(*) filter(where kind='vehicle'),
    'presentInCatalogue',count(*) filter(where kind='vehicle' and present),
    'absentFromCatalogue',count(*) filter(where kind='vehicle' and not present),
    'tripsWithPresentIdentifier',coalesce(sum(trips) filter(where kind='vehicle' and present),0),
    'tripsWithAbsentIdentifier',coalesce(sum(trips) filter(where kind='vehicle' and not present),0)))
  into answer from classified;
  return answer;
end; $$;
revoke all on function public.s2t_preview_bolt_catalogue_gap(text[],text[]) from public,anon,authenticated,service_role;
grant execute on function public.s2t_preview_bolt_catalogue_gap(text[],text[]) to service_role;
