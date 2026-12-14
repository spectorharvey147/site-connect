CREATE FUNCTION public.admin_attach_pending_claim_file(
  p_token text, p_claim_id text, p_expense_id uuid, p_path text
) RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  actor jsonb := public.app_session(p_token);
  target public.claims%ROWTYPE;
BEGIN
  IF coalesce(actor->>'role', '') NOT IN ('Admin', 'Super Admin') THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;

  SELECT * INTO target FROM public.claims WHERE claim_id = p_claim_id FOR UPDATE;
  IF NOT FOUND OR target.department_id IS NULL
    OR target.department_id::text IS DISTINCT FROM actor->>'department_id'
    OR target.status NOT IN ('Submitted', 'Pending Admin Verification') THEN
    RAISE EXCEPTION 'This claim is no longer available for Admin Verification';
  END IF;

  IF p_path IS NULL OR split_part(p_path, '/', 1) <> target.claim_id
    OR split_part(p_path, '/', 2) <> 'admin-verification'
    OR split_part(p_path, '/', 3) !~ '^[0-9a-f-]{36}\.(jpg|png|pdf)$'
    OR split_part(p_path, '/', 4) <> ''
    OR NOT EXISTS (
      SELECT 1 FROM storage.objects WHERE bucket_id = 'claim-attachments'
        AND name = p_path AND archived_at IS NULL AND NOT is_delete_marker
    ) THEN
    RAISE EXCEPTION 'The uploaded attachment could not be found';
  END IF;

  IF p_expense_id IS NOT NULL THEN
    UPDATE public.expense_items
    SET attachment_ids = array_append(coalesce(attachment_ids, '{}'::text[]), p_path)
    WHERE id = p_expense_id AND claim_id = p_claim_id
      AND NOT (p_path = ANY(coalesce(attachment_ids, '{}'::text[])));
    IF NOT FOUND AND NOT EXISTS (
      SELECT 1 FROM public.expense_items WHERE id = p_expense_id AND claim_id = p_claim_id
    ) THEN
      RAISE EXCEPTION 'The selected expense does not belong to this claim';
    END IF;
  END IF;

  UPDATE public.claims
  SET drive_file_ids = array_append(coalesce(drive_file_ids, '{}'::text[]), p_path)
  WHERE claim_id = p_claim_id AND NOT (p_path = ANY(coalesce(drive_file_ids, '{}'::text[])));
  IF FOUND THEN
    INSERT INTO public.audit_logs(action, performed_by, target_type, target_id, details)
    VALUES ('claim_attachment_added', actor->>'email', 'claim', p_claim_id,
      jsonb_build_object('path', p_path, 'expense_id', p_expense_id)::text);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_attach_pending_claim_file(text,text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_attach_pending_claim_file(text,text,uuid,text) TO service_role;
