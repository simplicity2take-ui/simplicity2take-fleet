-- V1 internal release: read-only catalogue checks, after reviewed installation.
-- Run only against an explicitly verified isolated environment.
-- Every row must return ok=true; this does not certify Auth or external storage.
with boundaries(table_name,policy_name) as (
  values ('vehicles','s2t internal vehicle read boundary'),
         ('documents','s2t document read boundary'),
         ('driver_shift_sessions','s2t internal native shift read boundary'),
         ('platform_trip_records','s2t internal platform trip read boundary'),
         ('platform_activity_events','s2t internal platform activity read boundary')
), service_functions(signature) as (
  values ('public.s2t_begin_internal_bolt_operation(uuid)'),
         ('public.s2t_apply_reserved_internal_bolt_snapshot(uuid,jsonb)'),
         ('public.s2t_cancel_pending_internal_bolt_operation(uuid,uuid,text)'),
         ('public.s2t_import_uber_trips(jsonb)'),
         ('public.s2t_preflight_uber_trips(jsonb)'),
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
order by 1;
