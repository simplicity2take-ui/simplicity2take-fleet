-- Candidate only. Use exact provider identifiers and confirmed review evidence.
-- Unknown IDs remain unresolved; ambiguous IDs must not enter any import.
create or replace function public.s2t_resolve_confirmed_bolt_driver(p_external_id text)
returns uuid language plpgsql stable security invoker set search_path='' as $$
declare matches int; candidate uuid;
begin
  if p_external_id is null or p_external_id='' or btrim(p_external_id)<>p_external_id then return null; end if;
  select count(*),min(m.id::text)::uuid into matches,candidate
  from (
    select d.id from public.drivers d
      where d.bolt_driver_uuid=btrim(d.bolt_driver_uuid) and lower(d.bolt_driver_uuid)=lower(p_external_id)
    union
    select r.driver_id from public.driver_identity_reviews r
      where r.platform='bolt' and r.decision='confirmed' and r.driver_id is not null
        -- Validated driver_identity_reviews_check enforces nonnull audit actor/time for confirmed rows.
        and lower(r.external_id)=lower(p_external_id)
  ) m;
  if matches>1 then raise exception 'BOLT_DRIVER_IDENTITY_AMBIGUOUS' using errcode='23505'; end if;
  return candidate;
end;
$$;
revoke all on function public.s2t_resolve_confirmed_bolt_driver(text) from public,anon,authenticated,service_role;
grant execute on function public.s2t_resolve_confirmed_bolt_driver(text) to service_role;
