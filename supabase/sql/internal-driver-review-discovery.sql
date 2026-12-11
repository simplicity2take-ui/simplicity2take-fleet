-- Candidate only, after internal-driver-contact-review.sql. No canonical writes.
-- The service must send a complete, verified roster for the configured fleet.
grant select(platform,external_id,decision,driver_id,email,phone) on public.driver_identity_reviews to service_role;
create function public.s2t_queue_driver_identity_reviews(p_platform text,p_actor_id uuid,p_roster jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare queued int; seen int;
begin
  if current_user<>'service_role' or not exists(
    select 1 from public.profiles p where p.id=p_actor_id and p.role='admin' and p.status='Ativo'
  ) then raise exception 'Active administrator required' using errcode='42501'; end if;
  if p_platform is null or p_platform not in ('bolt','uber') or jsonb_typeof(p_roster) is distinct from 'array'
  then raise exception 'Invalid roster' using errcode='22023'; end if;
  seen:=jsonb_array_length(p_roster);
  if seen=0 or seen>10000 or octet_length(p_roster::text)>3000000 then
    raise exception 'Invalid roster size' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_roster) x where jsonb_typeof(x) is distinct from 'object'
    or jsonb_typeof(x->'external_id') is distinct from 'string' or x->>'external_id' is null
    or length(x->>'external_id') not between 1 and 256 or btrim(x->>'external_id')<>x->>'external_id'
    or (x ? 'name' and jsonb_typeof(x->'name') not in ('string','null'))
    or (x ? 'email' and jsonb_typeof(x->'email') not in ('string','null'))
    or (x ? 'phone' and jsonb_typeof(x->'phone') not in ('string','null')))
    or exists(select 1 from jsonb_array_elements(p_roster) x group by lower(x->>'external_id') having count(*)>1)
  then raise exception 'Invalid or duplicate roster identity' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(17484143);
  -- Rejected identities are not silently reopened. Existing pending/confirmed rows
  -- remain unchanged; an admin can explicitly add a corrected proposal.
  with roster as (
    select x->>'external_id' external_id,coalesce(nullif(left(btrim(x->>'name'),200),''),'Motorista sem nome') provider_name,
      case when length(x->>'email')<=254 and public.s2t_review_contact_key('email',x->>'email') is not null then btrim(x->>'email') end email,
      case when length(x->>'phone')<=64 and public.s2t_review_contact_key('phone',x->>'phone') is not null then btrim(x->>'phone') end phone
    from jsonb_array_elements(p_roster) x
  ), normalized as (
    select *,public.s2t_review_contact_key('email',email) e,public.s2t_review_contact_key('phone',phone) p from roster
  ), candidates as (
    select r.*, (
      select case when count(distinct m.driver_id)=1
        and (r.e is null or (select count(*) from normalized x where x.e=r.e)=1)
        and (r.p is null or (select count(*) from normalized x where x.p=r.p)=1)
        then min(m.driver_id::text)::uuid end
      from (
        select d.id driver_id from public.drivers d where
          (r.e is not null and public.s2t_review_contact_key('email',d.email)=r.e)
          or (r.p is not null and public.s2t_review_contact_key('phone',d.phone)=r.p)
        union all
        select a.driver_id from public.driver_identity_reviews a where a.decision='confirmed' and
          ((r.e is not null and public.s2t_review_contact_key('email',a.email)=r.e)
          or (r.p is not null and public.s2t_review_contact_key('phone',a.phone)=r.p))
      ) m
    ) suggested
    from normalized r where not exists(
      select 1 from public.drivers d where lower(case when p_platform='bolt' then d.bolt_driver_uuid else d.uber_driver_uuid end)=lower(r.external_id)
    ) and not exists(
      select 1 from public.driver_identity_reviews q where q.platform=p_platform and lower(q.external_id)=lower(r.external_id)
    )
  )
  insert into public.driver_identity_reviews(platform,external_id,provider_name,email,phone,suggested_driver_id)
  select p_platform,external_id,provider_name,email,phone,suggested from candidates
  on conflict do nothing;
  get diagnostics queued = row_count;
  return jsonb_build_object('rosterCount',seen,'queuedCount',queued,'unchangedCount',seen-queued);
end;
$$;
revoke all on function public.s2t_queue_driver_identity_reviews(text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.s2t_queue_driver_identity_reviews(text,uuid,jsonb) to service_role;
