-- V1 candidate. One irreversible reservation per logical upload operation.
-- No external call holds a database lock; no automatic timeout/takeover, since
-- a previous handler might still be uploading or have committed remotely.
create table fleet_private.document_upload_reservations (
  upload_id uuid primary key,
  actor_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  reserved_at timestamptz not null default now()
);
alter table fleet_private.document_upload_reservations enable row level security;
revoke all on table fleet_private.document_upload_reservations from public, anon, authenticated, service_role;

create function fleet_private.reserve_document_upload(
  p_upload_id uuid, p_fingerprint text, p_recover_only boolean
) returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  previous_actor uuid;
  previous_fingerprint text;
begin
  if actor is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Administrador ativo necessário.' using errcode = '42501';
  end if;
  if p_upload_id is null or p_upload_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$'
      or p_recover_only is null then
    raise exception 'Pedido de carregamento inválido.' using errcode = '22023';
  end if;
  if not p_recover_only then
    insert into fleet_private.document_upload_reservations(upload_id,actor_id,fingerprint)
    values(p_upload_id,actor,p_fingerprint)
    on conflict (upload_id) do nothing;
    if found then return 'reserved'; end if;
  end if;
  select r.actor_id,r.fingerprint into previous_actor,previous_fingerprint
  from fleet_private.document_upload_reservations r where r.upload_id=p_upload_id;
  if not found then
    -- Only a read-only lookup may recover a pre-migration operation.
    -- An unexpected missing reservation on the write path never authorizes it.
    return case when p_recover_only then 'recover_legacy' else 'conflict' end;
  end if;
  if previous_actor is distinct from actor or previous_fingerprint is distinct from p_fingerprint then
    return 'conflict';
  end if;
  return case when p_recover_only then 'recover' else 'pending' end;
end;
$$;
revoke all on function fleet_private.reserve_document_upload(uuid,text,boolean) from public, anon, authenticated, service_role;
grant execute on function fleet_private.reserve_document_upload(uuid,text,boolean) to authenticated;

-- Exposed RPC is invoker; the privileged implementation stays in the
-- already-private fleet_private schema. It returns status only, never rows.
create function public.s2t_reserve_internal_document_upload(
  p_upload_id uuid, p_fingerprint text, p_recover_only boolean
) returns text
language sql volatile security invoker set search_path = ''
as $$
  select fleet_private.reserve_document_upload(p_upload_id,p_fingerprint,p_recover_only);
$$;
revoke all on function public.s2t_reserve_internal_document_upload(uuid,text,boolean) from public, anon, authenticated, service_role;
grant execute on function public.s2t_reserve_internal_document_upload(uuid,text,boolean) to authenticated;
