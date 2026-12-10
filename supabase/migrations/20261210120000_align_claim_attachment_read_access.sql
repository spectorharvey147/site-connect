ALTER POLICY claims_read ON public.claims USING (
  (SELECT lower(btrim(public.app_current_role()))) IN ('accounts', 'master admin', 'masteradmin', 'master_admin', 'master-admin')
  OR (
    (SELECT public.app_current_department_id()) IS NOT NULL
    AND department_id = (SELECT public.app_current_department_id())
    AND (
      (SELECT lower(btrim(public.app_current_role()))) IN ('admin', 'administrator', 'super admin', 'superadmin', 'super_admin', 'super-admin')
      OR lower(btrim(user_email)) = (SELECT lower(btrim(public.app_current_email())))
      OR lower(btrim(manager_email)) = (SELECT lower(btrim(public.app_current_email())))
    )
  )
);
