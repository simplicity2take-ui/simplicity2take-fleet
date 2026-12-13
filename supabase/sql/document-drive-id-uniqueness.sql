-- Reviewed V1 proposal: apply only in a verified isolated database first.
-- No data is deleted, merged, modified or reassigned.
-- Existing duplicates (including blank non-NULL IDs) deliberately stop installation.
-- Before installation, inspect competing indexes and count duplicate ID groups.
CREATE UNIQUE INDEX s2t_internal_documents_drive_file_id_uidx
  ON public.documents (drive_file_id);
