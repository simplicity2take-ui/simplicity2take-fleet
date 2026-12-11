-- Internal SIMPLICITY2TAKE release: preserve vehicle/driver and assignment history.
-- Review and exercise in the disposable validation environment before any deployment.

create or replace function public.s2t_is_active_internal_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and coalesce(p.status, 'Ativo') = 'Ativo'
  );
$function$;

revoke all on function public.s2t_is_active_internal_admin() from public, anon, authenticated;

-- Called only after locking the relevant driver or vehicle row. The native
-- shift start RPC locks those same rows before inserting a session.
-- Installations without the optional native shift module remain supported.
create or replace function public.s2t_require_no_open_internal_shift(p_driver_id uuid, p_vehicle_id uuid)
returns void
language plpgsql
set search_path = ''
as $function$
begin
  if to_regclass('public.driver_shift_sessions') is null then
    return;
  end if;
  if exists (
    select 1 from public.driver_shift_sessions s
    where s.ended_at is null
      and (s.driver_id = p_driver_id or s.vehicle_id = p_vehicle_id)
  ) then
    raise exception 'Existe um turno aberto. Termine ou encerre o turno antes de continuar.'
      using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.s2t_require_no_open_internal_shift(uuid, uuid) from public, anon, authenticated;

create or replace function public.s2t_save_internal_vehicle(
  p_vehicle_id uuid,
  p_plate text,
  p_brand text,
  p_model text,
  p_vehicle_year integer,
  p_vin text,
  p_status text,
  p_driver_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_today date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  v_vehicle_id uuid := p_vehicle_id;
  v_driver_ids uuid[] := coalesce(p_driver_ids, '{}'::uuid[]);
  v_existing_status text;
  v_current_driver_ids uuid[] := '{}'::uuid[];
  v_created boolean := false;
begin
  if auth.uid() is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Sem permissão para gerir viaturas' using errcode = '42501';
  end if;
  if nullif(btrim(p_plate), '') is null then
    raise exception 'Indique a matrícula' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('Ativo', 'Manutenção', 'Inativo') then
    raise exception 'Estado da viatura inválido' using errcode = '22023';
  end if;
  if cardinality(v_driver_ids) <> (
    select count(distinct requested.driver_id)
    from unnest(v_driver_ids) requested(driver_id)
  ) then
    raise exception 'A lista de motoristas contém valores repetidos ou inválidos' using errcode = '22023';
  end if;
  -- Read status under the same lock used for driver deactivation.
  lock table public.vehicle_assignments in share row exclusive mode;
  if exists (
    select 1
    from unnest(v_driver_ids) requested(driver_id)
    left join public.drivers d on d.id = requested.driver_id
    where d.id is null or coalesce(d.status, 'Ativo') <> 'Ativo'
  ) then
    raise exception 'Só podem ser associados motoristas ativos' using errcode = '23514';
  end if;

  if v_vehicle_id is null then
    if p_status <> 'Ativo' and cardinality(v_driver_ids) > 0 then
      raise exception 'Só uma viatura ativa pode receber motoristas' using errcode = '23514';
    end if;
    if p_status = 'Inativo' then
      raise exception 'Uma viatura nova não pode ser criada como inativa' using errcode = '23514';
    end if;
    insert into public.vehicles (plate, brand, model, vehicle_year, vin, status)
    values (
      upper(btrim(p_plate)), coalesce(btrim(p_brand), ''), coalesce(btrim(p_model), ''),
      p_vehicle_year, nullif(btrim(p_vin), ''), p_status
    )
    returning id into v_vehicle_id;
    v_created := true;
  else
    select v.status into v_existing_status
    from public.vehicles v
    where v.id = v_vehicle_id
    for update;
    if not found then
      raise exception 'Viatura não encontrada' using errcode = 'P0002';
    end if;
    if p_status = 'Inativo' and v_existing_status is distinct from 'Inativo' then
      raise exception 'Use a ação Arquivar para preservar o histórico' using errcode = '23514';
    end if;

    if p_status <> 'Ativo' then
      perform public.s2t_require_no_open_internal_shift(null, v_vehicle_id);
    end if;

    select coalesce(array_agg(va.driver_id order by va.driver_id), '{}'::uuid[])
      into v_current_driver_ids
    from public.vehicle_assignments va
    where va.vehicle_id = v_vehicle_id
      and (va.active_from is null or va.active_from <= v_today)
      and (va.active_until is null or va.active_until >= v_today);

    -- An open-ended interval starting today must not overlap a scheduled
    -- interval for the same vehicle and driver. Leave the schedule untouched.
    if p_status = 'Ativo' and exists (
      select 1
      from public.vehicle_assignments va
      where va.vehicle_id = v_vehicle_id
        and va.active_from > v_today
        and va.driver_id = any(v_driver_ids)
        and not (va.driver_id = any(v_current_driver_ids))
    ) then
      raise exception 'Existe uma associação futura. Reveja o agendamento antes de continuar.'
        using errcode = '22023';
    end if;

    if p_status <> 'Ativo'
       and (select coalesce(array_agg(x.driver_id order by x.driver_id), '{}'::uuid[])
            from unnest(v_driver_ids) x(driver_id))
           is distinct from v_current_driver_ids then
      raise exception 'As associações só podem mudar enquanto a viatura está ativa' using errcode = '23514';
    end if;
    if exists (
      select 1
      from public.vehicle_assignments va
      where va.vehicle_id = v_vehicle_id
        and va.active_from = v_today
        and (va.active_until is null or va.active_until >= v_today)
        and not (va.driver_id = any(v_driver_ids))
    ) then
      raise exception 'Uma associação iniciada hoje não pode ser removida sem perder histórico. Reveja-a amanhã.'
        using errcode = '22023';
    end if;

    update public.vehicles
       set plate = upper(btrim(p_plate)),
           brand = coalesce(btrim(p_brand), ''),
           model = coalesce(btrim(p_model), ''),
           vehicle_year = p_vehicle_year,
           vin = nullif(btrim(p_vin), ''),
           status = p_status
     where id = v_vehicle_id;
  end if;

  if p_status = 'Ativo' then
    update public.vehicle_assignments va
       set active_until = v_today - 1
     where va.vehicle_id = v_vehicle_id
       and (va.active_from is null or va.active_from < v_today)
       and (va.active_until is null or va.active_until >= v_today)
       and not (va.driver_id = any(v_driver_ids));

    insert into public.vehicle_assignments (vehicle_id, driver_id, active_from, active_until)
    select v_vehicle_id, requested.driver_id, v_today, null
    from unnest(v_driver_ids) requested(driver_id)
    where not exists (
      select 1
      from public.vehicle_assignments va
      where va.vehicle_id = v_vehicle_id
        and va.driver_id = requested.driver_id
        and (va.active_from is null or va.active_from <= v_today)
        and (va.active_until is null or va.active_until >= v_today)
    );
  end if;

  return jsonb_build_object('vehicle_id', v_vehicle_id, 'created', v_created);
end;
$function$;

revoke all on function public.s2t_save_internal_vehicle(uuid, text, text, text, integer, text, text, uuid[])
  from public, anon;
grant execute on function public.s2t_save_internal_vehicle(uuid, text, text, text, integer, text, text, uuid[])
  to authenticated;

create or replace function public.s2t_update_internal_driver(
  p_driver_id uuid,
  p_full_name text,
  p_email text,
  p_phone text,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_existing_status text;
  v_today date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  v_closed integer := 0;
begin
  if auth.uid() is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Sem permissão para gerir motoristas' using errcode = '42501';
  end if;
  if nullif(btrim(p_full_name), '') is null then
    raise exception 'Indique o nome do motorista' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('Ativo', 'Inativo') then
    raise exception 'Estado do motorista inválido' using errcode = '22023';
  end if;
  lock table public.vehicle_assignments in share row exclusive mode;
  select d.status into v_existing_status
  from public.drivers d where d.id = p_driver_id for update;
  if not found then raise exception 'Motorista não encontrado' using errcode = 'P0002'; end if;

  if p_status = 'Inativo' and v_existing_status is distinct from 'Inativo' then
    perform public.s2t_require_no_open_internal_shift(p_driver_id, null);
    if exists (
      select 1 from public.vehicle_assignments
      where driver_id = p_driver_id and active_from > v_today
    ) then
      raise exception 'Existe uma associação futura. Reveja o agendamento antes de continuar.'
        using errcode = '22023';
    end if;
    if exists (
      select 1 from public.vehicle_assignments
      where driver_id = p_driver_id and active_from = v_today
        and (active_until is null or active_until >= v_today)
    ) then
      raise exception 'O motorista tem uma associação iniciada hoje. Para preservar o histórico, desative-o amanhã.'
        using errcode = '22023';
    end if;
    update public.vehicle_assignments
       set active_until = v_today - 1
     where driver_id = p_driver_id
       and (active_from is null or active_from < v_today)
       and (active_until is null or active_until >= v_today);
    get diagnostics v_closed = row_count;
  end if;

  update public.drivers
     set full_name = btrim(p_full_name),
         email = nullif(btrim(p_email), ''),
         phone = nullif(btrim(p_phone), ''),
         status = p_status
   where id = p_driver_id;
  return jsonb_build_object('driver_id', p_driver_id, 'closed_assignments', v_closed, 'status', p_status);
end;
$function$;

revoke all on function public.s2t_update_internal_driver(uuid, text, text, text, text) from public, anon;
grant execute on function public.s2t_update_internal_driver(uuid, text, text, text, text) to authenticated;

create or replace function public.s2t_archive_internal_vehicle(p_vehicle_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_today date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  v_closed integer := 0;
begin
  if auth.uid() is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Sem permissão para arquivar viaturas' using errcode = '42501';
  end if;
  lock table public.vehicle_assignments in share row exclusive mode;
  perform 1 from public.vehicles where id = p_vehicle_id for update;
  if not found then raise exception 'Viatura não encontrada' using errcode = 'P0002'; end if;
  perform public.s2t_require_no_open_internal_shift(null, p_vehicle_id);
  if exists (
    select 1 from public.vehicle_assignments
    where vehicle_id = p_vehicle_id and active_from > v_today
  ) then
    raise exception 'Existe uma associação futura. Reveja o agendamento antes de continuar.'
      using errcode = '22023';
  end if;
  if exists (
    select 1 from public.vehicle_assignments
    where vehicle_id = p_vehicle_id and active_from = v_today
      and (active_until is null or active_until >= v_today)
  ) then
    raise exception 'A viatura tem uma associação iniciada hoje. Para preservar o histórico, arquive-a amanhã.'
      using errcode = '22023';
  end if;
  update public.vehicle_assignments
     set active_until = v_today - 1
   where vehicle_id = p_vehicle_id
     and (active_from is null or active_from < v_today)
     and (active_until is null or active_until >= v_today);
  get diagnostics v_closed = row_count;
  update public.vehicles set status = 'Inativo' where id = p_vehicle_id;
  return jsonb_build_object('vehicle_id', p_vehicle_id, 'closed_assignments', v_closed, 'status', 'Inativo');
end;
$function$;

revoke all on function public.s2t_archive_internal_vehicle(uuid) from public, anon;
grant execute on function public.s2t_archive_internal_vehicle(uuid) to authenticated;

create or replace function public.s2t_deactivate_internal_driver(p_driver_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_today date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  v_closed integer := 0;
begin
  if auth.uid() is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Sem permissão para desativar motoristas' using errcode = '42501';
  end if;
  lock table public.vehicle_assignments in share row exclusive mode;
  perform 1 from public.drivers where id = p_driver_id for update;
  if not found then raise exception 'Motorista não encontrado' using errcode = 'P0002'; end if;
  perform public.s2t_require_no_open_internal_shift(p_driver_id, null);
  if exists (
    select 1 from public.vehicle_assignments
    where driver_id = p_driver_id and active_from > v_today
  ) then
    raise exception 'Existe uma associação futura. Reveja o agendamento antes de continuar.'
      using errcode = '22023';
  end if;
  if exists (
    select 1 from public.vehicle_assignments
    where driver_id = p_driver_id and active_from = v_today
      and (active_until is null or active_until >= v_today)
  ) then
    raise exception 'O motorista tem uma associação iniciada hoje. Para preservar o histórico, desative-o amanhã.'
      using errcode = '22023';
  end if;
  update public.vehicle_assignments
     set active_until = v_today - 1
   where driver_id = p_driver_id
     and (active_from is null or active_from < v_today)
     and (active_until is null or active_until >= v_today);
  get diagnostics v_closed = row_count;
  update public.drivers set status = 'Inativo' where id = p_driver_id;
  return jsonb_build_object('driver_id', p_driver_id, 'closed_assignments', v_closed, 'status', 'Inativo');
end;
$function$;

revoke all on function public.s2t_deactivate_internal_driver(uuid) from public, anon;
grant execute on function public.s2t_deactivate_internal_driver(uuid) to authenticated;

-- Historic parent rows and assignment intervals are managed through the RPCs above.
revoke delete on table public.drivers, public.vehicles, public.vehicle_assignments from anon, authenticated;
revoke insert, update on table public.vehicle_assignments from anon, authenticated;
revoke insert, update on table public.vehicles from anon, authenticated;
revoke update on table public.drivers from anon, authenticated;
