-- Dedicated empty homologation only. No login credentials, email or actual files.
BEGIN;
SET LOCAL statement_timeout = '20s';
DO $seed$
DECLARE a uuid:=gen_random_uuid(); p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); pi uuid:=gen_random_uuid();
 d1 uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); di uuid:=gen_random_uuid();
 v1 uuid:=gen_random_uuid(); v2 uuid:=gen_random_uuid(); vf uuid:=gen_random_uuid(); vp uuid:=gen_random_uuid();
 c1 uuid:=gen_random_uuid(); c2 uuid:=gen_random_uuid();
 today date := (now() at time zone 'Europe/Lisbon')::date;
BEGIN
 IF EXISTS(SELECT 1 FROM auth.users) OR EXISTS(SELECT 1 FROM public.profiles)
 OR EXISTS(SELECT 1 FROM public.drivers) OR EXISTS(SELECT 1 FROM public.vehicles)
 OR EXISTS(SELECT 1 FROM public.documents) OR EXISTS(SELECT 1 FROM public.vehicle_assignments)
 OR EXISTS(SELECT 1 FROM public.document_viewers) OR EXISTS(SELECT 1 FROM public.driver_shift_sessions)
 OR EXISTS(SELECT 1 FROM fleet_private.shift_access) THEN
   RAISE EXCEPTION 'Refusing test on populated environment';
 END IF;
 -- FK-only synthetic identities in a reverted transaction. No Auth credentials.
 INSERT INTO auth.users(id,aud,role) VALUES(a,'authenticated','authenticated'),(p1,'authenticated','authenticated'),(p2,'authenticated','authenticated'),(pi,'authenticated','authenticated');
 INSERT INTO public.profiles(id,role,status,full_name) VALUES (a,'admin','Ativo','Fixture admin'),(p1,'driver','Ativo','Fixture A'),(p2,'driver','Ativo','Fixture B'),(pi,'driver','Inativo','Fixture inactive');
 INSERT INTO public.drivers(id,profile_id,full_name,status) VALUES(d1,p1,'Fixture A','Ativo'),(d2,p2,'Fixture B','Ativo'),(di,pi,'Fixture inactive','Inativo');
 INSERT INTO public.vehicles(id,plate,brand,model,status,vehicle_year) VALUES (v1,'FIX-A','Fixture','A','Ativo',2026),(v2,'FIX-B','Fixture','B','Ativo',2026),(vf,'FIX-F','Fixture','Future','Ativo',2026),(vp,'FIX-P','Fixture','Past','Ativo',2026);
 INSERT INTO public.vehicle_assignments(vehicle_id,driver_id,active_from,active_until,active,source) VALUES
 (v1,d1,today-2,null,true,'manual'),(v2,d2,today-2,null,true,'manual'),(vf,d1,today+1,null,true,'manual'),(vp,d1,today-10,today-1,true,'manual');
 INSERT INTO public.documents(id,name,driver_id,vehicle_id,expiry_date) VALUES
 (gen_random_uuid(),'a-personal',d1,null,today+10),
 (gen_random_uuid(),'b-personal',d2,null,today+10),
 (gen_random_uuid(),'inactive-personal',di,null,today+10),
 (gen_random_uuid(),'a-today',null,v1,today),
 (gen_random_uuid(),'a-expired',null,v1,today-1),
 (gen_random_uuid(),'a-undated',null,v1,null),
 (gen_random_uuid(),'b-vehicle',null,v2,today+10),
 (gen_random_uuid(),'future-assignment',null,vf,today+10),
 (gen_random_uuid(),'past-assignment',null,vp,today+10),
 (gen_random_uuid(),'invalid-both',d1,v1,today+10),
 (c1,'company-granted',null,null,today+10),
 (c2,'company-denied',null,null,today+10),
 (gen_random_uuid(),'company-ungranted',null,null,today+10);
 INSERT INTO public.document_viewers(document_id,driver_id,can_view) VALUES(c1,d1,true),(c2,d1,false),(c1,d2,false);
 INSERT INTO fleet_private.shift_access(driver_id,enabled,test_mode) VALUES(d1,true,true),(d2,true,true),(di,true,true);
 PERFORM set_config('fleet.test.admin',a::text,true);
 PERFORM set_config('fleet.test.p1',p1::text,true);
 PERFORM set_config('fleet.test.p2',p2::text,true);
 PERFORM set_config('fleet.test.pi',pi::text,true);
 PERFORM set_config('fleet.test.d1',d1::text,true);
 PERFORM set_config('fleet.test.v1',v1::text,true);
 PERFORM set_config('fleet.test.v2',v2::text,true);
 PERFORM set_config('fleet.test.qr1',(select qr_token from public.vehicles where id=v1),true);
 PERFORM set_config('fleet.test.qr2',(select qr_token from public.vehicles where id=v2),true);
END $seed$;
SET LOCAL ROLE authenticated;
DO $test$
DECLARE a text:=current_setting('fleet.test.admin'); p1 text:=current_setting('fleet.test.p1'); p2 text:=current_setting('fleet.test.p2'); pi text:=current_setting('fleet.test.pi');
 v1 uuid:=current_setting('fleet.test.v1')::uuid; d1 uuid:=current_setting('fleet.test.d1')::uuid;
 qr1 text:=current_setting('fleet.test.qr1'); qr2 text:=current_setting('fleet.test.qr2');
 req uuid:=gen_random_uuid(); close_req uuid:=gen_random_uuid(); shift1 uuid; shift2 uuid; s jsonb; vals text[]; affected int;
BEGIN
 -- 1-3: A sees only valid own/assigned/granted docs and current vehicle; can't create.
 PERFORM set_config('request.jwt.claim.sub',p1,true);
 SELECT array_agg(name order by name) INTO vals FROM public.documents;
 IF vals IS DISTINCT FROM ARRAY['a-personal','a-today','a-undated','company-granted'] THEN RAISE EXCEPTION 'A document boundary: %',vals; END IF;
 IF (SELECT array_agg(plate order by plate) FROM public.vehicles) IS DISTINCT FROM ARRAY['FIX-A'] THEN RAISE EXCEPTION 'A assignment boundary'; END IF;
 BEGIN
   INSERT INTO public.documents(id,name) VALUES(gen_random_uuid(),'forbidden');
   RAISE EXCEPTION 'DRIVER_INSERT_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 -- 4-5: B sees only own records and assigned vehicle.
 PERFORM set_config('request.jwt.claim.sub',p2,true);
 IF (SELECT array_agg(name order by name) FROM public.documents) IS DISTINCT FROM ARRAY['b-personal','b-vehicle'] THEN RAISE EXCEPTION 'B document boundary'; END IF;
 IF (SELECT array_agg(plate order by plate) FROM public.vehicles) IS DISTINCT FROM ARRAY['FIX-B'] THEN RAISE EXCEPTION 'B assignment boundary'; END IF;
 -- 6-8: Inactive account cannot see documents, vehicles or start test shifts.
 PERFORM set_config('request.jwt.claim.sub',pi,true);
 IF EXISTS(SELECT 1 FROM public.documents) THEN RAISE EXCEPTION 'Inactive documents visible'; END IF;
 IF EXISTS(SELECT 1 FROM public.vehicles) THEN RAISE EXCEPTION 'Inactive vehicles visible'; END IF;
 IF (public.fleet_shift_access()->>'can_start')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'Inactive shift access'; END IF;
 -- 9-10: Admin sees all 13 metadata rows (including expired), all 4 vehicles.
 PERFORM set_config('request.jwt.claim.sub',a,true);
 IF (SELECT count(*) FROM public.documents)<>13 THEN RAISE EXCEPTION 'Admin document count'; END IF;
 IF (SELECT count(*) FROM public.vehicles)<>4 THEN RAISE EXCEPTION 'Admin vehicle count'; END IF;
 -- 11-14: Driver A recognizes QR, starts test shift, repeated request returns same shift, cannot start second.
 PERFORM set_config('request.jwt.claim.sub',p1,true);
 IF (public.fleet_shift_vehicle(qr1)->>'id')::uuid IS DISTINCT FROM v1 THEN RAISE EXCEPTION 'QR recognition'; END IF;
 s:=public.fleet_shift_start(qr1,req); shift1:=(s->>'id')::uuid;
 IF shift1 IS NULL OR (s->>'is_test')::boolean IS DISTINCT FROM true OR (s->>'driver_id')::uuid IS DISTINCT FROM d1 THEN RAISE EXCEPTION 'Start attribution'; END IF;
 IF (public.fleet_shift_start(qr1,req)->>'id')::uuid IS DISTINCT FROM shift1 THEN RAISE EXCEPTION 'Duplicate start not idempotent'; END IF;
 BEGIN
   PERFORM public.fleet_shift_start(qr2,gen_random_uuid());
   RAISE EXCEPTION 'SECOND_SHIFT_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE '%turno aberto%' THEN RAISE; END IF; END;
 -- 15-17: B can't read, end A's shift, or start on occupied vehicle.
 PERFORM set_config('request.jwt.claim.sub',p2,true);
 IF EXISTS(SELECT 1 FROM public.driver_shift_sessions WHERE id=shift1) THEN RAISE EXCEPTION 'Other driver sees shift'; END IF;
 BEGIN
   PERFORM public.fleet_shift_end(shift1,gen_random_uuid());
   RAISE EXCEPTION 'OTHER_SHIFT_END_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE '%Turno não encontrado%' THEN RAISE; END IF; END;
 BEGIN
   PERFORM public.fleet_shift_start(qr1,gen_random_uuid());
   RAISE EXCEPTION 'OCCUPIED_VEHICLE_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE '%turno aberto%' THEN RAISE; END IF; END;
 -- 18-19: Admin archive/deactivation blocked by open shift.
 PERFORM set_config('request.jwt.claim.sub',a,true);
 BEGIN
   PERFORM public.s2t_archive_internal_vehicle(v1);
   RAISE EXCEPTION 'ARCHIVE_OPEN_SHIFT_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN OTHERS THEN IF SQLSTATE='XX000' OR lower(SQLERRM) NOT LIKE '%turno%' THEN RAISE; END IF; END;
 BEGIN
   PERFORM public.s2t_deactivate_internal_driver(d1);
   RAISE EXCEPTION 'DEACTIVATE_OPEN_SHIFT_ACCEPTED' USING ERRCODE='XX000';
 EXCEPTION WHEN OTHERS THEN IF SQLSTATE='XX000' OR lower(SQLERRM) NOT LIKE '%turno%' THEN RAISE; END IF; END;
 -- 20-21: Close own shift, repeated request returns same closure.
 PERFORM set_config('request.jwt.claim.sub',p1,true);
 s:=public.fleet_shift_end(shift1,close_req);
 IF s->>'ended_at' IS NULL OR s->>'closure_kind' IS DISTINCT FROM 'driver' THEN RAISE EXCEPTION 'Driver closure failed'; END IF;
 IF public.fleet_shift_end(shift1,close_req) IS DISTINCT FROM s THEN RAISE EXCEPTION 'Closure not idempotent'; END IF;
 -- 22-23: Vehicle is released for second driver; admin can close with explicit reason.
 PERFORM set_config('request.jwt.claim.sub',p2,true);
 s:=public.fleet_shift_start(qr1,gen_random_uuid()); shift2:=(s->>'id')::uuid;
 IF shift2 IS NULL OR shift2=shift1 OR (s->>'is_test')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'Vehicle not released'; END IF;
 PERFORM set_config('request.jwt.claim.sub',a,true);
 s:=public.fleet_shift_admin_close(shift2,gen_random_uuid(),'Encerramento fictício para validação');
 IF s->>'ended_at' IS NULL OR s->>'closure_kind' IS DISTINCT FROM 'admin' OR s->>'closure_note' IS DISTINCT FROM 'Encerramento fictício para validação' THEN RAISE EXCEPTION 'Admin closure failed'; END IF;
 -- 24-25: Audit trail and no pending open shift.
 IF (SELECT count(*) FROM public.driver_shift_sessions WHERE is_test)<>2 THEN RAISE EXCEPTION 'Test shift audit trail'; END IF;
 IF EXISTS(SELECT 1 FROM public.driver_shift_sessions WHERE ended_at IS NULL) THEN RAISE EXCEPTION 'Open shift remains'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
SELECT 'passed' as result,25 as checks,
 (SELECT count(*) FROM auth.users) as users,
 (SELECT count(*) FROM public.profiles) as profiles,
 (SELECT count(*) FROM public.drivers) as drivers,
 (SELECT count(*) FROM public.vehicles) as vehicles,
 (SELECT count(*) FROM public.documents) as documents,
 (SELECT count(*) FROM public.vehicle_assignments) as assignments,
 (SELECT count(*) FROM public.document_viewers) as grants,
 (SELECT count(*) FROM public.driver_shift_sessions) as shifts,
 (SELECT count(*) FROM fleet_private.shift_access) as pilot_access;
