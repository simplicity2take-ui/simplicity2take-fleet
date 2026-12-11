-- V1 internal: catalogue-only baseline, after the reviewed base schema.
-- Run on the explicitly verified disposable target. No row contents are returned.
-- Every check must be true before running the separate data preflight.
with required_columns(table_name,column_name,type_name) as (
  values
    ('profiles','id','uuid'),('profiles','role','text'),('profiles','status','text'),
    ('drivers','id','uuid'),('drivers','profile_id','uuid'),('drivers','status','text'),
    ('drivers','email','text'),('drivers','phone','text'),
    ('vehicles','id','uuid'),('vehicles','status','text'),
    ('vehicles','plate','text'),('vehicles','vehicle_year','integer'),('vehicles','vin','text'),
    ('vehicle_assignments','driver_id','uuid'),('vehicle_assignments','vehicle_id','uuid'),
    ('vehicle_assignments','source','text'),('vehicle_assignments','active','boolean'),('vehicle_assignments','active_from','date'),('vehicle_assignments','active_until','date'),
    ('documents','id','uuid'),('documents','driver_id','uuid'),('documents','vehicle_id','uuid'),
    ('documents','drive_file_id','text'),('documents','expiry_date','date'),
    ('documents','name','text'),('documents','document_type','text'),('documents','document_number','text'),
    ('documents','policy_number','text'),('documents','issue_date','date'),('documents','observations','text'),
    ('documents','original_file_name','text'),('documents','mime_type','text'),
    ('documents','drive_web_view_link','text'),('documents','uploaded_by','uuid'),
    ('document_viewers','document_id','uuid'),('document_viewers','driver_id','uuid'),('document_viewers','can_view','boolean'),
    ('platform_trip_records','platform','text'),('platform_trip_records','source_trip_id','text'),
    ('platform_activity_events','event_key','text')
), required_roles(role_name) as (
  values ('anon'),('authenticated'),('service_role')
), required_rls(table_name) as (
  values ('profiles'),('drivers'),('vehicles'),('vehicle_assignments'),('documents'),('document_viewers'),
         ('platform_trip_records'),('platform_activity_events')
)
select 'column:'||r.table_name||'.'||r.column_name as check_name,
  exists(select 1 from pg_catalog.pg_attribute a
    where a.attrelid=to_regclass('public.'||r.table_name) and a.attname=r.column_name
      and a.attnum>0 and not a.attisdropped
      and (a.atttypid=to_regtype(r.type_name)
        or (r.table_name='profiles' and r.column_name='role'
          and a.atttypid=to_regtype('public.app_role')
          and (select array_agg(e.enumlabel::text order by e.enumlabel::text)
               from pg_catalog.pg_enum e where e.enumtypid=a.atttypid)=array['admin','driver']::text[]))) as ok
from required_columns r
union all
select 'role:'||r.role_name,exists(select 1 from pg_catalog.pg_roles p where p.rolname=r.role_name)
from required_roles r
union all
select 'rls:'||r.table_name,exists(select 1 from pg_catalog.pg_class c
  where c.oid=to_regclass('public.'||r.table_name) and c.relrowsecurity)
from required_rls r
union all
select 'function:auth.uid()',to_regprocedure('auth.uid()') is not null
union all
select 'function:s2t_is_admin()',to_regprocedure('public.s2t_is_admin()') is not null
union all
select 'function:s2t_driver_id()',to_regprocedure('public.s2t_driver_id()') is not null
union all
select 'document_viewer_pair_unique',exists(
  select 1 from pg_catalog.pg_index i
  join pg_catalog.pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
  join pg_catalog.pg_attribute b on b.attrelid=i.indrelid and b.attnum=i.indkey[1]
  where i.indrelid=to_regclass('public.document_viewers')
    and i.indisunique and i.indisvalid and i.indisready and i.indpred is null
    and i.indnkeyatts=2 and ((a.attname='document_id' and b.attname='driver_id')
      or (a.attname='driver_id' and b.attname='document_id'))
)
order by 1;
