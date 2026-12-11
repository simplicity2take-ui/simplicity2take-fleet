-- Candidate only. Single internal fleet; no automatic expiry of unknown writes.
create table if not exists public.s2t_internal_bolt_operations (
  sync_id uuid primary key,
  state text not null check (state in ('pending','rejected','committed')),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists s2t_internal_bolt_one_pending
  on public.s2t_internal_bolt_operations ((true)) where state='pending';
alter table public.s2t_internal_bolt_operations enable row level security;
revoke all on public.s2t_internal_bolt_operations from public, anon, authenticated, service_role;
grant select,insert,update on public.s2t_internal_bolt_operations to service_role;

create or replace function public.s2t_begin_internal_bolt_operation(p_sync_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_pending uuid; v_outcome jsonb;
begin
  if current_user <> 'service_role' or p_sync_id is null then raise exception 'Server role and identifier required'; end if;
  lock table public.s2t_internal_bolt_operations in share row exclusive mode;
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

create or replace function public.s2t_apply_reserved_internal_bolt_snapshot(p_sync_id uuid,p_snapshot jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_state text; v_result jsonb;
begin
  if current_user <> 'service_role' then raise exception 'Server role required'; end if;
  select state into v_state from public.s2t_internal_bolt_operations where sync_id=p_sync_id for update;
  if v_state is distinct from 'pending' then raise exception 'No pending Bolt operation'; end if;
  v_result := public.s2t_apply_internal_bolt_snapshot(p_sync_id,p_snapshot);
  update public.s2t_internal_bolt_operations set state='committed',finished_at=now() where sync_id=p_sync_id;
  return v_result;
end; $$;

revoke all on function public.s2t_begin_internal_bolt_operation(uuid) from public,anon,authenticated;
revoke all on function public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.s2t_begin_internal_bolt_operation(uuid),public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb) to service_role;
