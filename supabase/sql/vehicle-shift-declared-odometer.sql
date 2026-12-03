-- Apply after vehicle-shift-register.sql. Existing declarations have no recorded odometer.
alter table public.vehicle_shift_events add column if not exists declared_odometer_km bigint
  check (declared_odometer_km between 0 and 9007199254740991);
