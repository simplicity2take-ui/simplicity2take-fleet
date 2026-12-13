-- Candidate for the single-company internal release only. Do not deploy or
-- enable Bolt writes until the full import and concurrent calls are validated.
create or replace function public.s2t_review_internal_bolt_assignment(
  p_driver_id uuid,
  p_vehicle_id uuid
)
returns text
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_today date := (now() at time zone 'Europe/Lisbon')::date;
  v_driver_status text;
  v_vehicle_status text;
  v_matches integer;
begin
  if current_user <> 'service_role' then
    raise exception 'Server role required' using errcode = '42501';
  end if;

  -- Same transaction/table lock as administrative fleet lifecycle RPCs.
  lock table public.vehicle_assignments in share row exclusive mode;
  select status into v_driver_status from public.drivers
    where id = p_driver_id for update;
  select status into v_vehicle_status from public.vehicles
    where id = p_vehicle_id for update;
  if v_driver_status is distinct from 'Ativo' or v_vehicle_status is distinct from 'Ativo' then
    return 'conflict';
  end if;

  -- An open-ended proposed interval overlaps every current or future interval.
  -- Missing starts, revocations and different pairs are conflicts, not repairs.
  if exists (
    select 1 from public.vehicle_assignments va
    where (va.driver_id = p_driver_id or va.vehicle_id = p_vehicle_id)
      and (va.active_until is null or va.active_until >= v_today)
      and (va.active is false or va.active_from is null or va.active_from > v_today
        or va.driver_id is distinct from p_driver_id
        or va.vehicle_id is distinct from p_vehicle_id)
  ) then
    return 'conflict';
  end if;

  select count(*) into v_matches from public.vehicle_assignments va
    where va.driver_id = p_driver_id and va.vehicle_id = p_vehicle_id
      and (va.active_until is null or va.active_until >= v_today);
  if v_matches > 1 then return 'conflict'; end if;
  if v_matches = 1 then return 'unchanged'; end if;

  insert into public.vehicle_assignments
    (driver_id, vehicle_id, active, active_from, active_until, source)
  values (p_driver_id, p_vehicle_id, true, v_today, null, 'bolt');
  return 'created';
end;
$function$;

revoke all on function public.s2t_review_internal_bolt_assignment(uuid, uuid) from public, anon, authenticated;
grant execute on function public.s2t_review_internal_bolt_assignment(uuid, uuid) to service_role;
