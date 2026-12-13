-- Candidate only: serialize identity checks with the existing unique trip key.
create or replace function public.s2t_import_uber_trips(p_trips jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare saved integer;
begin
  if current_user <> 'service_role' then
    raise exception 'Server role required';
  end if;
  if p_trips is null or jsonb_typeof(p_trips) <> 'array' then
    raise exception 'Invalid Uber trip payload';
  end if;

  insert into public.platform_trip_records as existing (
    platform, source_trip_id, driver_id, vehicle_id, platform_driver_uuid,
    platform_vehicle_uuid, vehicle_plate, order_status, accepted_at, pickup_at,
    dropoff_at, finished_at, ride_distance_km, observed_at
  )
  select 'uber', t.source_trip_id, t.driver_id, t.vehicle_id,
    nullif(btrim(t.platform_driver_uuid), ''), nullif(btrim(t.platform_vehicle_uuid), ''),
    case when regexp_replace(upper(t.vehicle_plate), '[^A-Z0-9]', '', 'g') <> '' then t.vehicle_plate end,
    t.order_status, t.accepted_at, t.pickup_at, t.dropoff_at, t.finished_at,
    t.ride_distance_km, t.observed_at
  from jsonb_to_recordset(p_trips) as t(
    source_trip_id text, driver_id uuid, vehicle_id uuid, platform_driver_uuid text,
    platform_vehicle_uuid text, vehicle_plate text, order_status text, accepted_at timestamptz,
    pickup_at timestamptz, dropoff_at timestamptz, finished_at timestamptz,
    ride_distance_km numeric, observed_at timestamptz
  )
  where nullif(btrim(t.source_trip_id), '') is not null
  on conflict (platform, source_trip_id) do update set
    driver_id = coalesce(existing.driver_id, excluded.driver_id),
    vehicle_id = coalesce(existing.vehicle_id, excluded.vehicle_id),
    platform_driver_uuid = coalesce(nullif(btrim(existing.platform_driver_uuid), ''), excluded.platform_driver_uuid),
    platform_vehicle_uuid = coalesce(nullif(btrim(existing.platform_vehicle_uuid), ''), excluded.platform_vehicle_uuid),
    vehicle_plate = case when nullif(regexp_replace(upper(existing.vehicle_plate), '[^A-Z0-9]', '', 'g'), '') is not null
                         then existing.vehicle_plate else excluded.vehicle_plate end,
    order_status = excluded.order_status,
    accepted_at = excluded.accepted_at,
    pickup_at = excluded.pickup_at,
    dropoff_at = excluded.dropoff_at,
    finished_at = excluded.finished_at,
    ride_distance_km = excluded.ride_distance_km,
    observed_at = excluded.observed_at
  where (existing.driver_id is null or excluded.driver_id is null or existing.driver_id = excluded.driver_id)
    and (existing.vehicle_id is null or excluded.vehicle_id is null or existing.vehicle_id = excluded.vehicle_id)
    and (nullif(btrim(existing.platform_driver_uuid), '') is null or excluded.platform_driver_uuid is null or btrim(existing.platform_driver_uuid) = excluded.platform_driver_uuid)
    and (nullif(btrim(existing.platform_vehicle_uuid), '') is null or excluded.platform_vehicle_uuid is null or btrim(existing.platform_vehicle_uuid) = excluded.platform_vehicle_uuid)
    and (nullif(regexp_replace(upper(existing.vehicle_plate), '[^A-Z0-9]', '', 'g'), '') is null
         or excluded.vehicle_plate is null
         or regexp_replace(upper(existing.vehicle_plate), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(excluded.vehicle_plate), '[^A-Z0-9]', '', 'g'));

  get diagnostics saved = row_count;
  if saved <> jsonb_array_length(p_trips) then
    raise exception 'UBER_TRIP_IDENTITY_CONFLICT: import not saved';
  end if;
  return saved;
end;
$$;
revoke all on function public.s2t_import_uber_trips(jsonb) from public, anon, authenticated;
grant execute on function public.s2t_import_uber_trips(jsonb) to service_role;
