-- Production activation is explicit and limited to the service role.
create table public.driver_review_discovery_control (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
alter table public.driver_review_discovery_control enable row level security;
revoke all on public.driver_review_discovery_control from public,anon,authenticated,service_role;
grant select on public.driver_review_discovery_control to service_role;
insert into public.driver_review_discovery_control(singleton,enabled) values(true,false);

create function public.s2t_driver_review_discovery_enabled()
returns boolean language sql stable security invoker set search_path='' as $$
  select current_user='service_role' and coalesce((select enabled from public.driver_review_discovery_control where singleton),false);
$$;
revoke all on function public.s2t_driver_review_discovery_enabled() from public,anon,authenticated,service_role;
grant execute on function public.s2t_driver_review_discovery_enabled() to service_role;
