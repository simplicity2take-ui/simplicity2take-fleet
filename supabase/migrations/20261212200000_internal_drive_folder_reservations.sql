-- V1 candidate: immutable mapping for a verified parent/name pair.
-- Only the hash of the key and Google folder ID are stored; no path or secret.
-- A second independent request may reuse the same provider ID; the provider's
-- create-with-reserved-ID conflict prevents two different folders being made.
create table fleet_private.drive_folder_reservations (
  folder_key text primary key check (folder_key ~ '^[0-9a-f]{64}$'),
  folder_id text not null unique check (folder_id ~ '^[A-Za-z0-9_-]{10,}$'),
  reserved_at timestamptz not null default now()
);
alter table fleet_private.drive_folder_reservations enable row level security;
revoke all on table fleet_private.drive_folder_reservations from public, anon, authenticated, service_role;

create function fleet_private.resolve_drive_folder(
  p_folder_key text, p_candidate_id text
) returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  selected_id text;
begin
  if auth.uid() is null or not public.s2t_is_active_internal_admin() then
    raise exception 'Administrador ativo necessário.' using errcode = '42501';
  end if;
  if p_folder_key is null or p_folder_key !~ '^[0-9a-f]{64}$' or
     (p_candidate_id is not null and p_candidate_id !~ '^[A-Za-z0-9_-]{10,}$') then
    raise exception 'Reserva de pasta inválida.' using errcode = '22023';
  end if;
  if p_candidate_id is not null then
    -- Do not overwrite an established mapping, even if the provider's
    -- current list is empty. The same provider ID cannot map to two keys.
    insert into fleet_private.drive_folder_reservations(folder_key,folder_id)
    values(p_folder_key,p_candidate_id)
    on conflict (folder_key) do nothing;
  end if;
  select r.folder_id into selected_id
  from fleet_private.drive_folder_reservations r where r.folder_key=p_folder_key;
  if p_candidate_id is not null and selected_id is null then
    raise exception 'Reserva de pasta por confirmar.' using errcode = '40001';
  end if;
  return selected_id;
end;
$$;
revoke all on function fleet_private.resolve_drive_folder(text,text) from public, anon, authenticated, service_role;
grant execute on function fleet_private.resolve_drive_folder(text,text) to authenticated;

create function public.s2t_resolve_internal_drive_folder(
  p_folder_key text, p_candidate_id text
) returns text
language sql volatile security invoker set search_path = ''
as $$
  select fleet_private.resolve_drive_folder(p_folder_key,p_candidate_id);
$$;
revoke all on function public.s2t_resolve_internal_drive_folder(text,text) from public, anon, authenticated, service_role;
grant execute on function public.s2t_resolve_internal_drive_folder(text,text) to authenticated;
