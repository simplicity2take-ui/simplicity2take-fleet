-- Review candidate only: not applied to production.
-- A confirmed row is identity evidence, not a login or trip reassignment.
create function public.s2t_review_contact_key(kind text, value text)
returns text language sql immutable strict security invoker set search_path='' as $$
  select case when kind='email' then
    case when btrim(value) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then lower(btrim(value)) end
  when kind='phone' then
    case when btrim(value) ~ '^\+?[0-9 ()-]+$' then
      case
        when btrim(value) !~ '^\+' and regexp_replace(value,'[^0-9]','','g') ~ '^[29][0-9]{8}$' then '351'||regexp_replace(value,'[^0-9]','','g')
        when regexp_replace(value,'[^0-9]','','g') ~ '^00351[29][0-9]{8}$' then substring(regexp_replace(value,'[^0-9]','','g') from 3)
        when regexp_replace(value,'[^0-9]','','g') ~ '^351[29][0-9]{8}$' then regexp_replace(value,'[^0-9]','','g')
        when btrim(value) ~ '^\+' and regexp_replace(value,'[^0-9]','','g') ~ '^[1-9][0-9]{7,14}$' then regexp_replace(value,'[^0-9]','','g')
      end
    end end;
$$;
revoke all on function public.s2t_review_contact_key(text,text) from public,anon,authenticated,service_role;
grant execute on function public.s2t_review_contact_key(text,text) to authenticated,service_role;

create table public.driver_identity_reviews (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('bolt','uber')),
  external_id text not null check (external_id=btrim(external_id) and length(external_id) between 1 and 256),
  provider_name text not null check (length(btrim(provider_name)) between 1 and 200),
  email text check (email is null or (length(email)<=254 and public.s2t_review_contact_key('email',email) is not null)),
  phone text check (phone is null or (length(phone)<=64 and public.s2t_review_contact_key('phone',phone) is not null)),
  suggested_driver_id uuid references public.drivers(id),
  driver_id uuid references public.drivers(id),
  decision text not null default 'pending' check (decision in ('pending','confirmed','rejected')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id),
  check ((decision='pending' and driver_id is null and decided_at is null and decided_by is null)
      or (decision='confirmed' and driver_id is not null and decided_at is not null and decided_by is not null)
      or (decision='rejected' and driver_id is null and decided_at is not null and decided_by is not null))
);
create unique index driver_identity_review_open_key on public.driver_identity_reviews(platform,lower(external_id)) where decision in ('pending','confirmed');
alter table public.driver_identity_reviews enable row level security;
revoke all on public.driver_identity_reviews from public,anon,authenticated,service_role;
grant select on public.driver_identity_reviews to authenticated;
grant insert(platform,external_id,provider_name,email,phone,suggested_driver_id) on public.driver_identity_reviews to authenticated,service_role;
grant update(decision,driver_id) on public.driver_identity_reviews to authenticated;
create policy review_admin_select on public.driver_identity_reviews for select to authenticated using (
  exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='admin' and p.status='Ativo')
);
create policy review_admin_insert on public.driver_identity_reviews for insert to authenticated with check (
  decision='pending' and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='admin' and p.status='Ativo')
);
create policy review_admin_update on public.driver_identity_reviews for update to authenticated using (
  decision='pending' and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='admin' and p.status='Ativo')
) with check (
  decision in ('confirmed','rejected') and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='admin' and p.status='Ativo')
);
create function public.s2t_decide_driver_identity_review()
returns trigger language plpgsql security invoker set search_path='' as $$
declare e text; p text;
begin
  if old.decision<>'pending' or new.decision not in ('confirmed','rejected') or
    not exists(select 1 from public.profiles x where x.id=auth.uid() and x.role='admin' and x.status='Ativo')
  then raise exception 'Review decision not allowed' using errcode='42501'; end if;
  -- Serialize review approvals. This relation is evidence only; downstream resolver must
  -- also recheck current canonical contacts and IDs before using a confirmed association.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Review requires read committed isolation';
  end if;
  perform pg_advisory_xact_lock(17484143);
  if new.decision='confirmed' then
    if new.driver_id is null then raise exception 'Select an existing driver'; end if;
    e:=public.s2t_review_contact_key('email',new.email);
    p:=public.s2t_review_contact_key('phone',new.phone);
    if exists(select 1 from public.drivers d where d.id<>new.driver_id and (
       lower(case when new.platform='bolt' then d.bolt_driver_uuid else d.uber_driver_uuid end)=lower(new.external_id)
       or public.s2t_review_contact_key('email',d.email)=e
       or public.s2t_review_contact_key('phone',d.phone)=p))
    or exists(select 1 from public.driver_identity_reviews r where r.decision='confirmed' and r.driver_id<>new.driver_id and (
       public.s2t_review_contact_key('email',r.email)=e or public.s2t_review_contact_key('phone',r.phone)=p))
    then raise exception 'Conflicting identity: resolve manually before confirming' using errcode='23505'; end if;
  elsif new.driver_id is not null then raise exception 'Rejected review cannot assign driver'; end if;
  new.decided_at:=now();
  new.decided_by:=auth.uid();
  return new;
end;
$$;
revoke all on function public.s2t_decide_driver_identity_review() from public,anon,authenticated,service_role;
create trigger decide_driver_identity_review before update on public.driver_identity_reviews
for each row execute function public.s2t_decide_driver_identity_review();
