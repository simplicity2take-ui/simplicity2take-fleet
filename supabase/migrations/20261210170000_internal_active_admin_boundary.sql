-- Candidate only: missing status is not positive authorization.
-- Preserve the existing function signatures and execute permissions.
create or replace function public.s2t_is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.status = 'Ativo'
  );
$$;

create or replace function public.s2t_is_active_internal_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.status = 'Ativo'
  );
$$;
revoke all on function public.s2t_is_active_internal_admin() from public, anon, authenticated;
