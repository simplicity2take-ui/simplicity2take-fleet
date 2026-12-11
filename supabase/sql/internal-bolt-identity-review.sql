-- Candidate only. Read-only review, no mapping or historical updates.
create or replace function public.s2t_preview_bolt_identity_review(p_drivers jsonb,p_vehicles jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare answer jsonb;
begin
  if current_user <> 'service_role' then raise exception 'Service role required' using errcode='42501'; end if;
  if jsonb_typeof(p_drivers) is distinct from 'array' or jsonb_typeof(p_vehicles) is distinct from 'array'
    or jsonb_array_length(p_drivers)>10000 or jsonb_array_length(p_vehicles)>10000
    or octet_length(p_drivers::text)+octet_length(p_vehicles::text)>5000000
  then raise exception 'Invalid catalogue' using errcode='22023'; end if;
  if exists(select 1 from (
    select 'driver' kind,x->>'external_id' id from jsonb_array_elements(p_drivers) x
    union all select 'vehicle',x->>'external_id' from jsonb_array_elements(p_vehicles) x
  ) t group by kind,upper(id) having count(*)>1 or upper(id) is null or upper(id)='' or length(upper(id))>256 or upper(id)<>btrim(upper(id)))
  then raise exception 'Invalid catalogue identifiers' using errcode='22023'; end if;
  with provider as (
    select 'driver' kind,x->>'external_id' external_id,left(x->>'label',200) label,
      nullif(lower(btrim(x->>'email')),'') a,
      nullif(regexp_replace(x->>'phone','[ ()+-]','','g'),'') b
    from jsonb_array_elements(p_drivers) x
    union all
    select 'vehicle',x->>'external_id',left(x->>'label',200),
      nullif(regexp_replace(upper(x->>'plate'),'[ -]','','g'),''),
      nullif(upper(btrim(x->>'vin')),'')
    from jsonb_array_elements(p_vehicles) x
  ), local_rows as (
    select 'driver' kind,id::text local_id,bolt_driver_uuid external_id,left(full_name,200) label,
      nullif(lower(btrim(email)),'') a,
      nullif(regexp_replace(phone,'[ ()+-]','','g'),'') b from public.drivers
    union all
    select 'vehicle',id::text,bolt_vehicle_uuid,left(plate,200),
      nullif(regexp_replace(upper(plate),'[ -]','','g'),''),
      nullif(upper(btrim(vin)),'') from public.vehicles
  ), gaps as (
    select 'driver' kind,platform_driver_uuid external_id,count(*) trips
    from public.platform_trip_records r where platform='bolt' and driver_id is null
      and nullif(btrim(platform_driver_uuid),'') is not null
      and not exists(select 1 from public.drivers d where lower(d.bolt_driver_uuid)=lower(r.platform_driver_uuid))
    group by platform_driver_uuid
    union all
    select 'vehicle',platform_vehicle_uuid,count(*)
    from public.platform_trip_records r where platform='bolt' and vehicle_id is null
      and nullif(btrim(platform_vehicle_uuid),'') is not null
      and not exists(select 1 from public.vehicles v where lower(v.bolt_vehicle_uuid)=lower(r.platform_vehicle_uuid))
    group by platform_vehicle_uuid
  ), evidence as (
    select g.*,p.label,p.external_id is not null present,
      m.n,m.both_count,m.unlinked_both,m.candidate_label,
      case when p.a is null then 0 else (select count(*) from provider q where q.kind=p.kind and q.a=p.a) end as provider_a,
      case when p.b is null then 0 else (select count(*) from provider q where q.kind=p.kind and q.b=p.b) end as provider_b
    from gaps g left join provider p on p.kind=g.kind and p.external_id=g.external_id
    cross join lateral (
      select count(*) n,count(*) filter(where l.a=p.a and l.b=p.b) both_count,
        count(*) filter(where l.a=p.a and l.b=p.b and nullif(btrim(l.external_id),'') is null) unlinked_both,
        min(l.label) filter(where l.a=p.a and l.b=p.b and nullif(btrim(l.external_id),'') is null) candidate_label
      from local_rows l where l.kind=g.kind and (l.a=p.a or l.b=p.b)
    ) m
  ), classified as (
    select *,case when not present then 'absent'
      when provider_a>1 or provider_b>1 or n>1 then 'ambiguous'
      when n=0 then 'no_match'
      when both_count=0 then 'one_field_only'
      when unlinked_both=0 then 'already_linked'
      else 'two_fields_review' end status
    from evidence
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'providerLabel',label,'trips',trips,
    'status',status,'candidateLabel',case when status='two_fields_review' then candidate_label else null end)
    order by kind,external_id),'[]'::jsonb) into answer from classified;
  return answer;
end; $$;
revoke all on function public.s2t_preview_bolt_identity_review(jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.s2t_preview_bolt_identity_review(jsonb,jsonb) to service_role;
