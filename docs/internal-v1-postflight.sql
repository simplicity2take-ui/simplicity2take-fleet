-- V1 internal release: read-only catalogue checks, after reviewed installation.
-- Run only against an explicitly verified isolated environment.
-- Every row must return ok=true; this does not certify Auth or external storage.
with boundaries(table_name,policy_name) as (
  values ('vehicles','s2t internal vehicle read boundary'),
         ('documents','s2t document read boundary'),
         ('document_viewers','s2t internal viewer read boundary'),
         ('driver_shift_sessions','s2t internal native shift read boundary'),
         ('platform_trip_records','s2t internal platform trip read boundary'),
         ('platform_activity_events','s2t internal platform activity read boundary')
), service_functions(signature) as (
  values ('public.s2t_begin_internal_bolt_operation(uuid)'),
         ('public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb)'),
         ('public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text)'),
         ('public.s2t_import_uber_trips(jsonb)'),
         ('public.s2t_preflight_uber_trips(jsonb)'),
         ('public.s2t_preview_bolt_catalogue_gap(text[],text[])'),
         ('s2t_bolt_internal.s2t_apply_internal_bolt_snapshot(uuid,jsonb)')
), resolved as (
  select signature, to_regprocedure(signature)::oid as function_oid from service_functions
), private_schema as (
  select to_regnamespace('s2t_bolt_internal')::oid as schema_oid
)
select 'restrictive_read:' || b.table_name as check_name,
  exists (
    select 1 from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    join pg_catalog.pg_policy p on p.polrelid=c.oid
    where n.nspname='public' and c.relname=b.table_name and c.relrowsecurity
      and p.polname=b.policy_name and not p.polpermissive and p.polcmd='r'
      and (0::oid=any(p.polroles) or (select oid from pg_catalog.pg_roles where rolname='authenticated')=any(p.polroles))
  ) as ok
from boundaries b
union all
select 'service_only:' || signature,
  coalesce(has_function_privilege('service_role',function_oid,'EXECUTE')
    and not has_function_privilege('anon',function_oid,'EXECUTE')
    and not has_function_privilege('authenticated',function_oid,'EXECUTE'),false)
from resolved
union all
select 'legacy_bolt_rpc_absent', to_regprocedure('public.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') is null
union all
select 'private_bolt_schema', coalesce(
  has_schema_privilege('service_role',schema_oid,'USAGE')
  and not has_schema_privilege('anon',schema_oid,'USAGE')
  and not has_schema_privilege('authenticated',schema_oid,'USAGE'),false)
from private_schema
union all
select 'drive_document_identity_unique', exists(
  select 1 from pg_catalog.pg_index i
  join pg_catalog.pg_class c on c.oid=i.indexrelid
  join pg_catalog.pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
  where i.indrelid=to_regclass('public.documents')
    and c.relname='s2t_internal_documents_drive_file_id_uidx'
    and i.indisunique and i.indisvalid and i.indisready
    and i.indnkeyatts=1 and i.indpred is null and a.attname='drive_file_id'
)
union all
select 'document_atomic_save_invoker', exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=to_regprocedure('public.s2t_save_internal_document(uuid,jsonb,uuid[])')
    and not p.prosecdef
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE')
)
union all
select 'document_edit_revision_trigger', exists (
  select 1 from pg_catalog.pg_trigger t
  join pg_catalog.pg_attribute a on a.attrelid=t.tgrelid
  where t.tgrelid=to_regclass('public.documents')
    and t.tgname='s2t_document_edit_revision' and t.tgenabled in ('O','A')
    and t.tgfoid=to_regprocedure('public.s2t_bump_document_edit_revision()')
    and not t.tgisinternal and t.tgtype=19
    and a.attname='edit_revision' and a.attnotnull and a.atttypid='bigint'::regtype
)
union all
select 'document_snapshot_invoker', exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=to_regprocedure('public.s2t_list_internal_documents()')
    and not p.prosecdef and p.provolatile='s'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE')
)
union all
select 'document_viewer_revision_trigger', exists (
  select 1 from pg_catalog.pg_trigger t
  where t.tgrelid=to_regclass('public.document_viewers')
    and t.tgname='s2t_document_viewer_revision' and t.tgenabled in ('O','A')
    and t.tgfoid=to_regprocedure('public.s2t_bump_document_viewer_revision()')
    and not t.tgisinternal and t.tgtype=29
)
union all
select 'private_document_upload_reservations', exists (
  select 1 from pg_catalog.pg_class c
  where c.oid=to_regclass('fleet_private.document_upload_reservations') and c.relrowsecurity
    and exists(select 1 from pg_catalog.pg_constraint k where k.conrelid=c.oid and k.contype='p')
    and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
)
union all
select 'document_upload_reservation_rpc',
  exists(select 1 from pg_catalog.pg_proc p where p.oid=to_regprocedure('public.s2t_reserve_internal_document_upload(uuid,text,boolean)')
    and not p.prosecdef and p.provolatile='v'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE'))
  and exists(select 1 from pg_catalog.pg_proc p where p.oid=to_regprocedure('fleet_private.reserve_document_upload(uuid,text,boolean)')
    and p.prosecdef and p.provolatile='v'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE'))
union all
select 'private_drive_folder_reservations', exists (
  select 1 from pg_catalog.pg_class c
  where c.oid=to_regclass('fleet_private.drive_folder_reservations') and c.relrowsecurity
    and exists(select 1 from pg_catalog.pg_constraint k where k.conrelid=c.oid and k.contype='p')
    and exists(select 1 from pg_catalog.pg_constraint k where k.conrelid=c.oid and k.contype='u')
    and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
)
union all
select 'drive_folder_reservation_rpc',
  exists(select 1 from pg_catalog.pg_proc p where p.oid=to_regprocedure('public.s2t_resolve_internal_drive_folder(text,text)')
    and not p.prosecdef and p.provolatile='v'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE'))
  and exists(select 1 from pg_catalog.pg_proc p where p.oid=to_regprocedure('fleet_private.resolve_drive_folder(text,text)')
    and p.prosecdef and p.provolatile='v'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE'))
order by 1;
