-- Candidate only. Explicit preview + authorized apply; no financial or vehicle writes.
-- The target is a single exact provider ID, never a name or contact.
create function public.s2t_preview_confirmed_bolt_history(p_driver uuid,p_external text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare answer jsonb;
begin
  if current_user<>'service_role' then raise exception 'Service role required' using errcode='42501';end if;
  if p_driver is null or public.s2t_resolve_confirmed_bolt_driver(p_external) is distinct from p_driver
  then raise exception 'Unconfirmed driver identity';end if;
  with matching as (
    select t.id,t.driver_id,t.vehicle_id,t.source_trip_id,t.order_status,t.platform_vehicle_uuid,t.vehicle_plate,
      (t.vehicle_id is not null and nullif(btrim(t.source_trip_id),'') is not null and
       (select count(*) from public.vehicles v where lower(v.bolt_vehicle_uuid)=lower(t.platform_vehicle_uuid))=1 and
       exists(select 1 from public.vehicles v where v.id=t.vehicle_id and lower(v.bolt_vehicle_uuid)=lower(t.platform_vehicle_uuid) and
         (nullif(btrim(t.vehicle_plate),'') is null or
          (nullif(regexp_replace(upper(t.vehicle_plate),'[^A-Z0-9]','','g'),'') is not null and
           regexp_replace(upper(t.vehicle_plate),'[^A-Z0-9]','','g')=regexp_replace(upper(v.plate),'[^A-Z0-9]','','g'))))) eligible
    from public.platform_trip_records t where t.platform='bolt' and lower(t.platform_driver_uuid)=lower(p_external)
  )
  select jsonb_build_object(
    'candidateCount',count(*) filter(where driver_id is null and eligible),
    'completedCount',count(*) filter(where driver_id is null and eligible and order_status='completed'),
    'blockedCount',count(*) filter(where driver_id is null and not coalesce(eligible,false)),
    'conflictCount',count(*) filter(where driver_id is not null and driver_id<>p_driver),
    'digest',encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(id,source_trip_id,vehicle_id,platform_vehicle_uuid,vehicle_plate,order_status)
       order by id) filter(where driver_id is null and eligible),'[]'::jsonb)::text,'UTF8')),'hex')
  ) into answer from matching;
  return answer;
end;$$;
revoke all on function public.s2t_preview_confirmed_bolt_history(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.s2t_preview_confirmed_bolt_history(uuid,text) to service_role;

-- A successful apply has a durable, immutable receipt for the administrator.
create table public.bolt_driver_history_reconciliation_receipts (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id),
  external_id text not null,
  actor_id uuid not null references public.profiles(id),
  preview_digest text not null check(preview_digest ~ '^[a-f0-9]{64}$'),
  records_updated int not null check(records_updated>0),
  completed_count int not null check(completed_count between 0 and records_updated),
  applied_at timestamptz not null default now()
);
alter table public.bolt_driver_history_reconciliation_receipts enable row level security;
revoke all on public.bolt_driver_history_reconciliation_receipts from public,anon,authenticated,service_role;
grant insert(driver_id,external_id,actor_id,preview_digest,records_updated,completed_count) on public.bolt_driver_history_reconciliation_receipts to service_role;
grant select on public.bolt_driver_history_reconciliation_receipts to authenticated;
create policy bolt_history_receipts_service_insert on public.bolt_driver_history_reconciliation_receipts for insert to service_role with check(
  exists(select 1 from public.profiles p where p.id=actor_id and p.role='admin' and p.status='Ativo')
);
create policy bolt_history_receipts_admin_read on public.bolt_driver_history_reconciliation_receipts for select to authenticated using(
  exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='admin' and p.status='Ativo')
);
-- Apply only after separately authorized preview, revalidate all evidence inside lock.
create function public.s2t_apply_confirmed_bolt_history(p_driver uuid,p_external text,p_expected_count int,p_expected_digest text,p_actor uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare actual jsonb; changed int;
begin
  if current_user<>'service_role' or not exists(select 1 from public.profiles where id=p_actor and role='admin' and status='Ativo')
  then raise exception 'Active administrator required' using errcode='42501';end if;
  if p_expected_count is null or p_expected_count<=0 or p_expected_digest is null or p_expected_digest !~ '^[a-f0-9]{64}$'
  then raise exception 'Explicit preview required';end if;
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'Read committed required';end if;
  perform pg_advisory_xact_lock(17484143);
  lock table public.drivers,public.vehicles,public.platform_trip_records in share row exclusive mode;
  actual:=public.s2t_preview_confirmed_bolt_history(p_driver,p_external);
  if (actual->>'candidateCount')::int<>p_expected_count or actual->>'digest'<>p_expected_digest
     or (actual->>'blockedCount')::int<>0 or (actual->>'conflictCount')::int<>0
  then raise exception 'History changed or contains conflicts; preview again';end if;
  update public.platform_trip_records set driver_id=p_driver
    where platform='bolt' and lower(platform_driver_uuid)=lower(p_external) and driver_id is null;
  get diagnostics changed=row_count;
  if changed<>p_expected_count then raise exception 'History changed; rolled back';end if;
  insert into public.bolt_driver_history_reconciliation_receipts(driver_id,external_id,actor_id,preview_digest,records_updated,completed_count)
    values(p_driver,p_external,p_actor,p_expected_digest,changed,(actual->>'completedCount')::int);
  return jsonb_build_object('driverRecordsUpdated',changed,'completedCount',actual->'completedCount','previewDigest',p_expected_digest);
end;$$;
revoke all on function public.s2t_apply_confirmed_bolt_history(uuid,text,int,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.s2t_apply_confirmed_bolt_history(uuid,text,int,text,uuid) to service_role;
