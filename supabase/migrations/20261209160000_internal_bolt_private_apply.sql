-- Candidate only. Remove the legacy unreserved PostgREST RPC entry point.
-- Keep the implementation in a private schema, and expose only the reserved wrapper.
create schema if not exists s2t_bolt_internal;
revoke all on schema s2t_bolt_internal from public,anon,authenticated,service_role;
grant usage on schema s2t_bolt_internal to service_role;

do $$
begin
  if to_regprocedure('s2t_bolt_internal.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') is null then
    alter function public.s2t_apply_internal_bolt_snapshot(uuid,jsonb) set schema s2t_bolt_internal;
  elsif to_regprocedure('public.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') is not null then
    raise exception 'Unexpected duplicate public Bolt apply; review migration order';
  end if;
end; $$;

revoke all on function s2t_bolt_internal.s2t_apply_internal_bolt_snapshot(uuid,jsonb) from public,anon,authenticated;
grant execute on function s2t_bolt_internal.s2t_apply_internal_bolt_snapshot(uuid,jsonb) to service_role;

create or replace function public.s2t_apply_reserved_internal_bolt_snapshot(p_sync_id uuid,p_snapshot jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_result jsonb;
begin
  if current_user <> 'service_role' then raise exception 'Server role required'; end if;
  select state into v_state from public.s2t_internal_bolt_operations where sync_id=p_sync_id for update;
  if v_state is distinct from 'pending' then raise exception 'No pending Bolt operation'; end if;
  v_result := s2t_bolt_internal.s2t_apply_internal_bolt_snapshot(p_sync_id,p_snapshot);
  update public.s2t_internal_bolt_operations set state='committed',finished_at=now() where sync_id=p_sync_id;
  return v_result;
end; $$;
revoke all on function public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb) to service_role;
