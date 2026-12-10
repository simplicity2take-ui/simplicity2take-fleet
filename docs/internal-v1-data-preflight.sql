-- READ ONLY. Run only after every catalogue preflight check is true,
-- using an authorized administrative database session in the disposable target.
-- Returns aggregate counts exclusively: no identities, file IDs, names or URLs.
-- block: must be zero; review: assess explicitly; inventory: record baseline.
select 'drive_duplicate_id_groups' as check_name,'block' as severity,count(*) as affected_count
from (select drive_file_id from public.documents where drive_file_id is not null group by drive_file_id having count(*)>1) q
union all
select 'documents_dual_owner','block',count(*) from public.documents where driver_id is not null and vehicle_id is not null
union all
select 'documents_missing_owner_reference','block',count(*) from public.documents d
where (d.driver_id is not null and not exists(select 1 from public.drivers x where x.id=d.driver_id))
   or (d.vehicle_id is not null and not exists(select 1 from public.vehicles x where x.id=d.vehicle_id))
union all
select 'viewer_missing_reference','block',count(*) from public.document_viewers v
where not exists(select 1 from public.documents d where d.id=v.document_id)
   or not exists(select 1 from public.drivers d where d.id=v.driver_id)
union all
select 'personal_document_explicit_grant','block',count(*) from public.document_viewers v
join public.documents d on d.id=v.document_id where d.driver_id is not null and v.can_view is true
union all
select 'assignment_missing_reference','block',count(*) from public.vehicle_assignments a
where not exists(select 1 from public.drivers d where d.id=a.driver_id)
   or not exists(select 1 from public.vehicles v where v.id=a.vehicle_id)
union all
select 'platform_trip_duplicate_identity_groups','block',count(*) from (
  select platform,source_trip_id from public.platform_trip_records group by platform,source_trip_id having count(*)>1
) q
union all
select 'platform_activity_duplicate_identity_groups','block',count(*) from (
  select event_key from public.platform_activity_events group by event_key having count(*)>1
) q
union all
select 'documents_missing_drive_id','review',count(*) from public.documents where drive_file_id is null or btrim(drive_file_id)=''
union all
select 'documents_legacy_direct_url','review',count(*) from public.documents
where nullif(btrim(drive_web_view_link),'') is not null
union all
select 'viewers_missing_permission_flag','review',count(*) from public.document_viewers where can_view is null
union all
select 'active_drivers_without_active_profile','review',count(*) from public.drivers d
where d.status='Ativo' and not exists(select 1 from public.profiles p where p.id=d.profile_id and p.role='driver' and p.status='Ativo')
union all
select 'active_assignment_missing_start','review',count(*) from public.vehicle_assignments
where coalesce(active,true) and active_from is null
union all
select 'assignments_invalid_date_order','review',count(*) from public.vehicle_assignments
where active_until<active_from
union all
select 'documents_total','inventory',count(*) from public.documents
union all
select 'viewers_total','inventory',count(*) from public.document_viewers
union all
select 'vehicles_total','inventory',count(*) from public.vehicles
union all
select 'drivers_total','inventory',count(*) from public.drivers
union all
select 'assignments_total','inventory',count(*) from public.vehicle_assignments
order by 1;
