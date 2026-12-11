-- Candidate bridge for a date-only assignment schema. Run only on an
-- explicitly approved isolated target before any dependent policy/function.
-- Existing dates remain the source of the assignment period. No row is
-- deleted, closed, reassigned or reclassified by this bridge.
do $bridge$
declare
  assignment_table regclass := to_regclass('public.vehicle_assignments');
  existing_type oid;
begin
  if assignment_table is null then
    raise exception 'Missing vehicle_assignments; review baseline';
  end if;
  if not exists(select 1 from pg_catalog.pg_attribute
      where attrelid=assignment_table and attname='active_from'
        and attnum>0 and not attisdropped and atttypid='date'::regtype)
    or not exists(select 1 from pg_catalog.pg_attribute
      where attrelid=assignment_table and attname='active_until'
        and attnum>0 and not attisdropped and atttypid='date'::regtype) then
    raise exception 'Incompatible assignment date columns; review baseline';
  end if;
  select atttypid into existing_type from pg_catalog.pg_attribute
    where attrelid=assignment_table and attname='active' and attnum>0 and not attisdropped;
  if existing_type is not null then
    if existing_type <> 'boolean'::regtype then
      raise exception 'Incompatible assignment active column; review baseline';
    end if;
    -- Preserve existing values, including explicit false, NULL and default.
    return;
  end if;
  if exists(select 1 from public.vehicle_assignments
      where active_from is null or active_until<active_from) then
    raise exception 'Unresolved assignment date anomalies; review baseline';
  end if;
  -- True means no explicit revocation flag. Date predicates remain mandatory
  -- even for historical and scheduled rows; this is not "currently active".
  alter table public.vehicle_assignments add column active boolean not null default true;
end
$bridge$;
