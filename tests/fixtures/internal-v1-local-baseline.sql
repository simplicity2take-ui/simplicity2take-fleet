-- Synthetic baseline only; auth schema and roles come from the disposable local stack.
create type public.app_role as enum ('admin','driver');
create table public.profiles(id uuid primary key references auth.users(id), role public.app_role, status text, full_name text, email text, phone text);
create table public.drivers(id uuid primary key default gen_random_uuid(), profile_id uuid unique references public.profiles(id), full_name text, status text, email text, phone text);
create table public.vehicles(id uuid primary key default gen_random_uuid(), qr_token text unique, plate text, brand text, model text, status text, vehicle_year integer,vin text);
create table public.vehicle_assignments(vehicle_id uuid references public.vehicles(id), driver_id uuid references public.drivers(id), active_from date, active_until date,source text);
create table public.documents(id uuid primary key, driver_id uuid references public.drivers(id), vehicle_id uuid references public.vehicles(id), expiry_date date, drive_file_id text,
  name text,document_type text,document_number text,policy_number text,issue_date date,observations text,original_file_name text,mime_type text,drive_web_view_link text,uploaded_by uuid);
create table public.document_viewers(document_id uuid references public.documents(id) on delete cascade, driver_id uuid references public.drivers(id), can_view boolean, primary key(document_id,driver_id));
revoke all on public.profiles,public.drivers,public.vehicles,public.vehicle_assignments,public.documents,public.document_viewers from anon,authenticated;
grant select on public.profiles,public.drivers,public.vehicles,public.vehicle_assignments,public.documents,public.document_viewers to authenticated;
grant insert,update,delete on public.documents,public.document_viewers to authenticated;
grant select,insert,update,delete on public.profiles,public.drivers,public.vehicles,public.vehicle_assignments,public.documents,public.document_viewers to service_role;
-- Intentionally permissive legacy helper, as in the PGlite test baseline.
create function public.is_admin() returns boolean language sql stable as $$ select true $$;
