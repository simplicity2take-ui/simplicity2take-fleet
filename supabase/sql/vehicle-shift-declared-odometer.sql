-- Apply after vehicle-shift-register.sql. Existing declarations have no recorded odometer.
alter table public.vehicle_shift_events add column if not exists declared_odometer_km bigint
  check (declared_odometer_km between 0 and 9007199254740991);

-- A replay refreshes the parser flags. Keep a disputed declaration pending across replays.
create or replace function public.fleet_shift_reimport_review()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  pending constant text := 'source_changed_pending_review';
begin
  if (old.source_hash, old.source_timestamp, old.registered_at, old.event_kind, old.driver_name, old.vehicle_plate)
       is distinct from
     (new.source_hash, new.source_timestamp, new.registered_at, new.event_kind, new.driver_name, new.vehicle_plate)
     or (old.driver_id is not null and old.driver_id is distinct from new.driver_id)
     or (old.vehicle_id is not null and old.vehicle_id is distinct from new.vehicle_id)
     or array_position(old.review_flags, pending) is not null then
    if array_position(new.review_flags, pending) is null then
      new.review_flags := array_append(new.review_flags, pending);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fleet_shift_reimport_review() from public;

-- A flags-only update by an authorized reviewer can clear the pending flag.
create or replace trigger fleet_shift_reimport_review
before update of source_hash, source_timestamp, registered_at, event_kind, driver_name, vehicle_plate,
                 driver_id, vehicle_id, declared_odometer_km on public.vehicle_shift_events
for each row execute function public.fleet_shift_reimport_review();
