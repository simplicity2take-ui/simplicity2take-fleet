-- Candidate only: internal single-company schema. Keep the write gate closed.
-- Depends on 20261209110000_internal_bolt_assignment_rpc.sql.
create table if not exists public.s2t_internal_bolt_apply_receipts (
  sync_id uuid primary key,
  payload_digest text not null,
  applied_at timestamptz not null default now(),
  outcome jsonb not null
);
alter table public.s2t_internal_bolt_apply_receipts enable row level security;
revoke all on public.s2t_internal_bolt_apply_receipts from public, anon, authenticated, service_role;
grant select, insert on public.s2t_internal_bolt_apply_receipts to service_role;

create or replace function public.s2t_apply_internal_bolt_snapshot(p_sync_id uuid, p_snapshot jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_digest text;
  v_receipt public.s2t_internal_bolt_apply_receipts%rowtype;
  v_item jsonb;
  v_id uuid;
  v_ids uuid[];
  v_seen_vehicles uuid[] := '{}';
  v_seen_drivers uuid[] := '{}';
  v_map jsonb := '{}';
  v_bolt text;
  v_plate text;
  v_email text;
  v_phone text;
  v_status text;
  v_vehicle_id uuid;
  v_vehicle_by_plate uuid;
  v_action text;
  v_vehicles_created int := 0;
  v_drivers_created int := 0;
  v_assignments_created int := 0;
  v_conflicts int := 0;
  v_outcome jsonb;
  v_now timestamptz := now();
begin
  if current_user <> 'service_role' then
    raise exception 'Server role required' using errcode = '42501';
  end if;
  if p_sync_id is null or p_snapshot is null or p_snapshot->>'version' is distinct from '1'
    or jsonb_typeof(p_snapshot->'vehicles') is distinct from 'array'
    or jsonb_typeof(p_snapshot->'drivers') is distinct from 'array'
    or octet_length(p_snapshot::text) > 2000000 then
    raise exception 'Invalid Bolt snapshot' using errcode = '22023';
  end if;
  if jsonb_array_length(p_snapshot->'vehicles') > 5000 or jsonb_array_length(p_snapshot->'drivers') > 5000 then
    raise exception 'Bolt snapshot too large' using errcode = '22023';
  end if;
  v_digest := encode(sha256(convert_to(p_snapshot::text,'UTF8')),'hex');

  -- Serialize identity checks and all writes with administrative lifecycle edits.
  lock table public.vehicle_assignments, public.drivers, public.vehicles in share row exclusive mode;
  select * into v_receipt from public.s2t_internal_bolt_apply_receipts where sync_id = p_sync_id;
  if found then
    if v_receipt.payload_digest is distinct from v_digest then
      raise exception 'Sync identifier already used for a different snapshot' using errcode = '22023';
    end if;
    return v_receipt.outcome;
  end if;

  for v_item in select value from jsonb_array_elements(p_snapshot->'vehicles') loop
    v_bolt := nullif(btrim(v_item->>'bolt_vehicle_uuid'),'');
    v_plate := nullif(btrim(v_item->>'plate'),'');
    v_status := v_item->>'status';
    if (v_bolt is null and v_plate is null) or v_status is null or v_status not in ('Ativo','Inativo') then
      raise exception 'Invalid vehicle identity or status' using errcode = '22023';
    end if;
    select coalesce(array_agg(id),'{}') into v_ids from public.vehicles
      where (v_bolt is not null and bolt_vehicle_uuid = v_bolt)
         or (v_plate is not null and upper(regexp_replace(plate,'[[:space:]-]+','','g')) = upper(regexp_replace(v_plate,'[[:space:]-]+','','g')));
    if cardinality(v_ids) > 1 then raise exception 'Ambiguous vehicle identity' using errcode = '23514'; end if;
    v_id := v_ids[1];
    if v_id is not null then
      if v_id = any(v_seen_vehicles) or exists (
        select 1 from public.vehicles where id=v_id and v_bolt is not null
          and nullif(btrim(bolt_vehicle_uuid),'') is not null and bolt_vehicle_uuid <> v_bolt
      ) then raise exception 'Conflicting vehicle identity' using errcode = '23514'; end if;
      update public.vehicles set
        plate=coalesce(v_plate,plate),
        model=coalesce(nullif(btrim(v_item->>'model'),''),model),
        vehicle_year=coalesce((v_item->>'vehicle_year')::integer,vehicle_year),
        vin=coalesce(nullif(btrim(v_item->>'vin'),''),vin),
        bolt_vehicle_uuid=coalesce(v_bolt,bolt_vehicle_uuid),
        bolt_last_synced_at=v_now
      where id=v_id;
    else
      insert into public.vehicles(plate,model,vehicle_year,vin,status,bolt_vehicle_uuid,bolt_last_synced_at)
      values(coalesce(v_plate,''),coalesce(nullif(btrim(v_item->>'model'),''),''),
        (v_item->>'vehicle_year')::integer,nullif(btrim(v_item->>'vin'),''),v_status,v_bolt,v_now)
      returning id into v_id;
      v_vehicles_created := v_vehicles_created+1;
    end if;
    v_seen_vehicles := array_append(v_seen_vehicles,v_id);
    if v_bolt is not null then v_map := v_map || jsonb_build_object('bolt:'||v_bolt,v_id); end if;
    if v_plate is not null then v_map := v_map || jsonb_build_object('plate:'||upper(regexp_replace(v_plate,'[[:space:]-]+','','g')),v_id); end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_snapshot->'drivers') loop
    v_bolt := nullif(btrim(v_item->>'bolt_driver_uuid'),'');
    v_email := nullif(btrim(v_item->>'email'),'');
    v_phone := nullif(btrim(v_item->>'phone'),'');
    v_status := v_item->>'status';
    if (v_bolt is null and v_email is null and v_phone is null) or v_status is null or v_status not in ('Ativo','Inativo') then
      raise exception 'Invalid driver identity or status' using errcode = '22023';
    end if;
    select coalesce(array_agg(id),'{}') into v_ids from public.drivers
      where (v_bolt is not null and bolt_driver_uuid = v_bolt)
         or (v_email is not null and lower(btrim(email)) = lower(v_email))
         or (v_phone is not null and regexp_replace(phone,'[[:space:]]+','','g') = regexp_replace(v_phone,'[[:space:]]+','','g'));
    if cardinality(v_ids) > 1 then raise exception 'Ambiguous driver identity' using errcode = '23514'; end if;
    v_id := v_ids[1];
    if v_id is not null then
      if v_id = any(v_seen_drivers) or exists (
        select 1 from public.drivers where id=v_id and v_bolt is not null
          and nullif(btrim(bolt_driver_uuid),'') is not null and bolt_driver_uuid <> v_bolt
      ) then raise exception 'Conflicting driver identity' using errcode = '23514'; end if;
      update public.drivers set
        full_name=coalesce(nullif(btrim(v_item->>'full_name'),''),full_name),
        email=coalesce(v_email,email),phone=coalesce(v_phone,phone),
        bolt_driver_uuid=coalesce(v_bolt,bolt_driver_uuid),
        bolt_partner_uuid=coalesce(nullif(btrim(v_item->>'bolt_partner_uuid'),''),bolt_partner_uuid),
        bolt_last_synced_at=v_now
      where id=v_id;
    else
      insert into public.drivers(full_name,email,phone,status,bolt_driver_uuid,bolt_partner_uuid,bolt_last_synced_at)
      values(coalesce(nullif(btrim(v_item->>'full_name'),''),'Motorista Bolt'),v_email,v_phone,
        v_status,v_bolt,nullif(btrim(v_item->>'bolt_partner_uuid'),''),v_now)
      returning id into v_id;
      v_drivers_created := v_drivers_created+1;
    end if;
    v_seen_drivers := array_append(v_seen_drivers,v_id);
    v_vehicle_id := (v_map->>('bolt:'||(v_item->>'vehicle_bolt_id')))::uuid;
    v_vehicle_by_plate := (v_map->>('plate:'||upper(regexp_replace(v_item->>'vehicle_plate','[[:space:]-]+','','g'))))::uuid;
    if v_vehicle_id is not null and v_vehicle_by_plate is not null and v_vehicle_id <> v_vehicle_by_plate then
      v_conflicts := v_conflicts+1;
    elsif coalesce(v_vehicle_id,v_vehicle_by_plate) is not null then
      v_action := public.s2t_review_internal_bolt_assignment(v_id,coalesce(v_vehicle_id,v_vehicle_by_plate));
      if v_action='created' then v_assignments_created:=v_assignments_created+1; end if;
      if v_action='conflict' then v_conflicts:=v_conflicts+1; end if;
    end if;
  end loop;
  v_outcome := jsonb_build_object('syncedAt',v_now,
    'vehicles',jsonb_build_object('received',cardinality(v_seen_vehicles),'created',v_vehicles_created,'updated',cardinality(v_seen_vehicles)-v_vehicles_created),
    'drivers',jsonb_build_object('received',cardinality(v_seen_drivers),'created',v_drivers_created,'updated',cardinality(v_seen_drivers)-v_drivers_created),
    'assignments',jsonb_build_object('created',v_assignments_created,'conflictsRequiringReview',v_conflicts));
  insert into public.s2t_internal_bolt_apply_receipts(sync_id,payload_digest,outcome) values(p_sync_id,v_digest,v_outcome);
  return v_outcome;
end;
$function$;

revoke all on function public.s2t_apply_internal_bolt_snapshot(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.s2t_apply_internal_bolt_snapshot(uuid,jsonb) to service_role;
