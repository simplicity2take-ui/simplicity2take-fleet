-- Candidate only: remove reliance on a legacy admin helper of unknown definition.
-- The explicit active-profile check is shared with the internal fleet lifecycle.
drop policy if exists native_shift_read on public.driver_shift_sessions;
create policy native_shift_read on public.driver_shift_sessions for select to authenticated using (
 public.s2t_is_admin() or exists (
  select 1 from public.drivers d join public.profiles p on p.id=d.profile_id
  where d.id=driver_shift_sessions.driver_id and p.id=auth.uid()
    and p.role='driver' and p.status='Ativo' and d.status='Ativo'
 )
);
drop policy if exists "s2t internal native shift read boundary" on public.driver_shift_sessions;
create policy "s2t internal native shift read boundary"
on public.driver_shift_sessions as restrictive for select to authenticated using (
 public.s2t_is_admin() or exists (
  select 1 from public.drivers d join public.profiles p on p.id=d.profile_id
  where d.id=driver_shift_sessions.driver_id and p.id=auth.uid()
    and p.role='driver' and p.status='Ativo' and d.status='Ativo'
 )
);

CREATE OR REPLACE FUNCTION fleet_private.shift_admin_close(p_shift_id uuid,p_request_id uuid,p_note text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE did uuid; s public.driver_shift_sessions;
BEGIN
 IF auth.uid() IS NULL OR NOT public.s2t_is_admin() THEN RAISE EXCEPTION 'Administrador ativo necessário.'; END IF;
 IF p_request_id IS NULL OR p_note IS NULL OR length(trim(p_note)) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'Indique um motivo entre 8 e 500 caracteres.'; END IF;
 SELECT driver_id INTO did FROM public.driver_shift_sessions WHERE id=p_shift_id;
 IF did IS NULL THEN RAISE EXCEPTION 'Turno não encontrado.'; END IF;
 PERFORM 1 FROM public.drivers WHERE id=did FOR UPDATE;
 IF NOT public.s2t_is_admin() THEN RAISE EXCEPTION 'Administrador ativo necessário.'; END IF;
 SELECT * INTO s FROM public.driver_shift_sessions WHERE id=p_shift_id FOR UPDATE;
 IF s.ended_at IS NOT NULL THEN
   IF s.closure_kind='admin' AND s.closed_by=auth.uid() AND s.end_request_id=p_request_id AND s.closure_note=trim(p_note) THEN RETURN to_jsonb(s); END IF;
   RAISE EXCEPTION 'Turno já encerrado; atualize os registos.';
 END IF;
 UPDATE public.driver_shift_sessions SET ended_at=clock_timestamp(),end_request_id=p_request_id,closed_by=auth.uid(),
   closure_kind='admin',closure_note=trim(p_note),next_review_at=clock_timestamp(),
   trip_review='{"state":"review","flags":["admin_closure_requires_review","platform_coverage_unconfirmed"]}'::jsonb,
   cartrack_review='{"state":"pending","reason":"admin_closure_requires_review"}'::jsonb
 WHERE id=s.id RETURNING * INTO s;
 RETURN to_jsonb(s);
END $$;

