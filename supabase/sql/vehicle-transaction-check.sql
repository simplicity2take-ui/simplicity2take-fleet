-- Install after vehicle-acquisitions.sql and vehicle-sales.sql.
begin;
create function public.fleet_check_vehicle_transactions(p_vehicle_id uuid)
returns table (purchase_revision integer, sale_revision integer, purchased_on date, sold_on date,
               purchase_km bigint, sale_km bigint, dates_reversed boolean, km_reversed boolean)
language sql stable security invoker set search_path = '' as $$
  select a.revision, s.revision, a.purchased_on, s.sold_on, a.purchase_km, s.sale_km,
         s.sold_on < a.purchased_on, s.sale_km < a.purchase_km
  from (select * from public.fleet_vehicle_acquisitions where vehicle_id = p_vehicle_id
        order by revision desc limit 1) a
  cross join (select * from public.fleet_vehicle_sales where vehicle_id = p_vehicle_id
              order by revision desc limit 1) s
  where s.void_reason is null
$$;
revoke all on function public.fleet_check_vehicle_transactions(uuid) from public, anon;
grant execute on function public.fleet_check_vehicle_transactions(uuid) to authenticated;
commit;
