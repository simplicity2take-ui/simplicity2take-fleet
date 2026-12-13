-- Only active administrators or active drivers with an affirmative grant may read viewer rows.
-- Do not join documents here: document visibility already queries document_viewers.
CREATE POLICY "s2t internal viewer read boundary"
ON public.document_viewers AS RESTRICTIVE
FOR SELECT TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (SELECT auth.uid()) AND p.role = 'admin' AND p.status = 'Ativo'
  )
  OR (
    can_view IS TRUE
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      JOIN public.drivers d ON d.profile_id = p.id
      WHERE p.id = (SELECT auth.uid()) AND p.role = 'driver' AND p.status = 'Ativo'
        AND d.id = document_viewers.driver_id AND d.status = 'Ativo'
    )
  )
);
