-- Candidate only. Resolve an operation interrupted before its reservation.
create or replace function public.s2t_begin_internal_bolt_operation(p_sync_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_pending uuid; v_outcome jsonb;
begin
  if current_user <> 'service_role' or p_sync_id is null then raise exception 'Server role and identifier required'; end if;
  -- Serialize reservation and recovery of not-yet-reserved references.
  perform pg_catalog.pg_advisory_xact_lock(273091, 9360);
  select outcome into v_outcome from public.s2t_internal_bolt_apply_receipts where sync_id=p_sync_id;
  if found then return jsonb_build_object('state','committed','outcome',v_outcome); end if;
  select state into v_state from public.s2t_internal_bolt_operations where sync_id=p_sync_id;
  if found then return jsonb_build_object('state',v_state); end if;
  select sync_id into v_pending from public.s2t_internal_bolt_operations where state='pending';
  if found then
    insert into public.s2t_internal_bolt_operations(sync_id,state,finished_at) values(p_sync_id,'rejected',now());
    return jsonb_build_object('state','busy','pending_sync_id',v_pending);
  end if;
  insert into public.s2t_internal_bolt_operations(sync_id,state) values(p_sync_id,'pending');
  return jsonb_build_object('state','reserved');
end; $$;

create or replace function public.s2t_cancel_pending_internal_bolt_operation(
  p_sync_id uuid,p_actor_id uuid,p_reason text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_outcome jsonb;
begin
  if current_user <> 'service_role' or p_sync_id is null or p_actor_id is null
    or p_reason is null or p_reason not in ('interrupted_request','confirmed_rollback','administrative_review') then
    raise exception 'Server role and valid recovery metadata required' using errcode='22023';
  end if;
  -- Serialize with first reservation, including references not yet recorded.
  perform pg_catalog.pg_advisory_xact_lock(273091, 9360);
  -- Lock before checking the receipt: if apply is in flight, wait for its
  -- commit/rollback. If cancellation wins, a delayed apply must fail its state check.
  select state into v_state from public.s2t_internal_bolt_operations where sync_id=p_sync_id for update;
  select outcome into v_outcome from public.s2t_internal_bolt_apply_receipts where sync_id=p_sync_id;
  if found then return jsonb_build_object('state','committed','outcome',v_outcome); end if;
  if v_state is null then
    -- A cancellation can win before the delayed request reaches reservation.
    -- The durable rejection prevents that request from starting later.
    insert into public.s2t_internal_bolt_operations(sync_id,state,finished_at)
      values(p_sync_id,'rejected',now());
    insert into public.s2t_internal_bolt_operation_recovery_audit(sync_id,actor_id,reason)
      values(p_sync_id,p_actor_id,p_reason);
    return jsonb_build_object('state','rejected','cancelled',true);
  end if;
  if v_state='rejected' then return jsonb_build_object('state','rejected'); end if;
  if v_state <> 'pending' then raise exception 'Inconsistent Bolt operation state'; end if;
  insert into public.s2t_internal_bolt_operation_recovery_audit(sync_id,actor_id,reason)
    values(p_sync_id,p_actor_id,p_reason);
  update public.s2t_internal_bolt_operations set state='rejected',finished_at=now() where sync_id=p_sync_id;
  return jsonb_build_object('state','rejected','cancelled',true);
end; $$;

revoke all on function public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text) to service_role;

revoke all on function public.s2t_begin_internal_bolt_operation(uuid) from public,anon,authenticated;
grant execute on function public.s2t_begin_internal_bolt_operation(uuid) to service_role;
