-- Candidate only. Manual, audited cancellation of a pending internal operation.
-- A delayed reserved apply must acquire the same row lock and recheck state.
create table if not exists public.s2t_internal_bolt_operation_recovery_audit (
  sync_id uuid primary key references public.s2t_internal_bolt_operations(sync_id),
  actor_id uuid not null,
  reason text not null check (reason in ('interrupted_request','confirmed_rollback','administrative_review')),
  resolved_at timestamptz not null default now()
);
alter table public.s2t_internal_bolt_operation_recovery_audit enable row level security;
revoke all on public.s2t_internal_bolt_operation_recovery_audit from public,anon,authenticated,service_role;
grant select,insert on public.s2t_internal_bolt_operation_recovery_audit to service_role;

create or replace function public.s2t_cancel_pending_internal_bolt_operation(
  p_sync_id uuid,p_actor_id uuid,p_reason text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_outcome jsonb;
begin
  if current_user <> 'service_role' or p_sync_id is null or p_actor_id is null
    or p_reason is null or p_reason not in ('interrupted_request','confirmed_rollback','administrative_review') then
    raise exception 'Server role and valid recovery metadata required' using errcode='22023';
  end if;
  -- Lock before checking the receipt: if apply is in flight, wait for its
  -- commit/rollback. If cancellation wins, a delayed apply must fail its state check.
  select state into v_state from public.s2t_internal_bolt_operations where sync_id=p_sync_id for update;
  select outcome into v_outcome from public.s2t_internal_bolt_apply_receipts where sync_id=p_sync_id;
  if found then return jsonb_build_object('state','committed','outcome',v_outcome); end if;
  if v_state is null then return jsonb_build_object('state','unknown'); end if;
  if v_state='rejected' then return jsonb_build_object('state','rejected'); end if;
  if v_state <> 'pending' then raise exception 'Inconsistent Bolt operation state'; end if;
  insert into public.s2t_internal_bolt_operation_recovery_audit(sync_id,actor_id,reason)
    values(p_sync_id,p_actor_id,p_reason);
  update public.s2t_internal_bolt_operations set state='rejected',finished_at=now() where sync_id=p_sync_id;
  return jsonb_build_object('state','rejected','cancelled',true);
end; $$;

revoke all on function public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text) to service_role;
