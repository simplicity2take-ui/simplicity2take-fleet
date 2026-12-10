-- V1 candidate: atomic metadata and permission write. No Drive calls.
-- SECURITY INVOKER preserves the caller's table grants and RLS.
alter table public.documents add column if not exists edit_revision bigint not null default 1;
create or replace function public.s2t_bump_document_edit_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.edit_revision := old.edit_revision + 1;
  return new;
end;
$$;
drop trigger if exists s2t_document_edit_revision on public.documents;
create trigger s2t_document_edit_revision before update on public.documents
for each row execute function public.s2t_bump_document_edit_revision();
revoke all on function public.s2t_bump_document_edit_revision() from public,anon,authenticated,service_role;

-- Legacy grants must also invalidate open edit forms. The parent revision
-- changes in the same transaction, including direct authenticated SQL writes.
-- New documents therefore begin at 1 + the number of inserted viewer rows.
create or replace function public.s2t_bump_document_viewer_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    -- A cascading parent delete may already have removed the document.
    update public.documents d set edit_revision=d.edit_revision where d.id=old.document_id;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.document_id is distinct from new.document_id then
    update public.documents d set edit_revision=d.edit_revision where d.id=old.document_id;
    if not found then raise exception 'Documento anterior inexistente ou sem acesso.' using errcode='42501'; end if;
  end if;
  update public.documents d set edit_revision=d.edit_revision where d.id=new.document_id;
  if not found then raise exception 'Documento inexistente ou sem acesso.' using errcode='42501'; end if;
  return new;
end;
$$;
drop trigger if exists s2t_document_viewer_revision on public.document_viewers;
create trigger s2t_document_viewer_revision after insert or update or delete on public.document_viewers
for each row execute function public.s2t_bump_document_viewer_revision();
revoke all on function public.s2t_bump_document_viewer_revision() from public,anon,authenticated,service_role;

create or replace function public.s2t_save_internal_document(
  p_document_id uuid, p_payload jsonb, p_viewer_ids uuid[]
) returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  incoming public.documents%rowtype;
  saved_id uuid;
  locked_revision bigint;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id=auth.uid() and p.role='admin' and p.status='Ativo'
  ) then
    raise exception 'Administrador ativo necessário.' using errcode='42501';
  end if;
  if p_payload is null or jsonb_typeof(p_payload)<>'object' or p_viewer_ids is null
      or array_position(p_viewer_ids,null) is not null then
    raise exception 'Pedido documental inválido.' using errcode='22023';
  end if;
  incoming := jsonb_populate_record(null::public.documents,p_payload);
  if nullif(btrim(incoming.name),'') is null or nullif(btrim(incoming.document_type),'') is null
      or nullif(btrim(incoming.drive_file_id),'') is null
      or (incoming.vehicle_id is not null and incoming.driver_id is not null)
      or (incoming.driver_id is not null and cardinality(p_viewer_ids)>0) then
    raise exception 'Documento ou titular inválido.' using errcode='22023';
  end if;
  if incoming.vehicle_id is not null and not exists(select 1 from public.vehicles v where v.id=incoming.vehicle_id) then
    raise exception 'Viatura inexistente.' using errcode='22023';
  end if;
  if incoming.driver_id is not null and not exists(select 1 from public.drivers d where d.id=incoming.driver_id) then
    raise exception 'Motorista inexistente.' using errcode='22023';
  end if;
  if exists(select 1 from unnest(p_viewer_ids) as requested(id)
      where not exists(select 1 from public.drivers d where d.id=requested.id)) then
    raise exception 'Visualizador inexistente.' using errcode='22023';
  end if;

  if p_document_id is null then
    insert into public.documents (
      id,name,document_type,document_number,policy_number,issue_date,expiry_date,observations,
      original_file_name,mime_type,drive_file_id,drive_web_view_link,vehicle_id,driver_id,uploaded_by
    ) values (
      coalesce(incoming.id,gen_random_uuid()),incoming.name,incoming.document_type,incoming.document_number,incoming.policy_number,
      incoming.issue_date,incoming.expiry_date,incoming.observations,incoming.original_file_name,
      incoming.mime_type,incoming.drive_file_id,null,incoming.vehicle_id,incoming.driver_id,auth.uid()
    ) returning id into saved_id;
  else
    -- Lock before changing the document or any grants. No other caller of
    -- this RPC can interleave permission reconciliation for the same row.
    select d.edit_revision into locked_revision from public.documents d where d.id=p_document_id for update;
    if not found then raise exception 'Documento inexistente ou sem acesso.' using errcode='22023'; end if;
    if incoming.edit_revision is distinct from locked_revision then
      raise exception 'O documento foi alterado entretanto. Reabra o formulário e reveja as alterações.' using errcode='40001';
    end if;
    update public.documents d set
      name=incoming.name,document_type=incoming.document_type,document_number=incoming.document_number,
      policy_number=incoming.policy_number,issue_date=incoming.issue_date,expiry_date=incoming.expiry_date,
      observations=incoming.observations,original_file_name=incoming.original_file_name,
      mime_type=incoming.mime_type,
      drive_web_view_link=case when d.drive_file_id is distinct from incoming.drive_file_id then null else d.drive_web_view_link end,
      drive_file_id=incoming.drive_file_id,vehicle_id=incoming.vehicle_id,driver_id=incoming.driver_id,
      uploaded_by=auth.uid()
    where d.id=p_document_id returning d.id into saved_id;
    if saved_id is null then raise exception 'Documento não atualizado.' using errcode='42501'; end if;
  end if;

  delete from public.document_viewers dv
    where dv.document_id=saved_id and not (dv.driver_id=any(p_viewer_ids));
  insert into public.document_viewers(document_id,driver_id,can_view)
    select saved_id,requested.id,true from (select distinct unnest(p_viewer_ids) as id) requested
    where not exists(select 1 from public.document_viewers dv
      where dv.document_id=saved_id and dv.driver_id=requested.id and dv.can_view is true)
    on conflict(document_id,driver_id) do update set can_view=true
    where public.document_viewers.can_view is distinct from true;
  return saved_id;
end;
$$;
revoke all on function public.s2t_save_internal_document(uuid,jsonb,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.s2t_save_internal_document(uuid,jsonb,uuid[]) to authenticated;

-- Read metadata and the visible explicit grants from the same statement snapshot.
-- INVOKER deliberately retains both tables' existing RLS boundaries.
create or replace function public.s2t_list_internal_documents()
returns setof jsonb
language sql stable security invoker set search_path = ''
as $$
  select to_jsonb(d) || jsonb_build_object('viewer_driver_ids', coalesce(
    (select jsonb_agg(dv.driver_id order by dv.driver_id)
     from public.document_viewers dv
     where dv.document_id=d.id and dv.can_view is true), '[]'::jsonb))
  from public.documents d
  order by d.id
$$;
revoke all on function public.s2t_list_internal_documents() from public,anon,authenticated,service_role;
grant execute on function public.s2t_list_internal_documents() to authenticated;
