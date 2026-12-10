-- Exact textual references are supported by the write RPC, not only UUIDs.
-- Return counts only; no provider identifiers or internal records leave the RPC.
create or replace function public.s2t_preflight_uber_trips(p_trips jsonb)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if current_user <> 'service_role' then
    raise exception 'Server role required';
  end if;
  if p_trips is null or jsonb_typeof(p_trips) <> 'array' then
    raise exception 'Invalid Uber trip payload';
  end if;
  select jsonb_build_object(
    'alreadyImported', count(*),
    'historicalConflicts', count(*) filter (where
      (r.driver_id is not null and t.driver_id is not null and r.driver_id <> t.driver_id)
      or (r.vehicle_id is not null and t.vehicle_id is not null and r.vehicle_id <> t.vehicle_id)
      or (nullif(btrim(r.platform_driver_uuid), '') is not null and nullif(btrim(t.platform_driver_uuid), '') is not null
          and btrim(r.platform_driver_uuid) <> btrim(t.platform_driver_uuid))
      or (nullif(btrim(r.platform_vehicle_uuid), '') is not null and nullif(btrim(t.platform_vehicle_uuid), '') is not null
          and btrim(r.platform_vehicle_uuid) <> btrim(t.platform_vehicle_uuid))
      or (nullif(regexp_replace(upper(r.vehicle_plate), '[^A-Z0-9]', '', 'g'), '') is not null
          and nullif(regexp_replace(upper(t.vehicle_plate), '[^A-Z0-9]', '', 'g'), '') is not null
          and regexp_replace(upper(r.vehicle_plate), '[^A-Z0-9]', '', 'g') <> regexp_replace(upper(t.vehicle_plate), '[^A-Z0-9]', '', 'g'))
    )
  ) into result
  from jsonb_to_recordset(p_trips) as t(
    source_trip_id text, driver_id uuid, vehicle_id uuid, platform_driver_uuid text,
    platform_vehicle_uuid text, vehicle_plate text
  )
  join public.platform_trip_records r on r.platform = 'uber' and r.source_trip_id = t.source_trip_id;
  return result;
end;
$$;
revoke all on function public.s2t_preflight_uber_trips(jsonb) from public, anon, authenticated;
grant execute on function public.s2t_preflight_uber_trips(jsonb) to service_role;
