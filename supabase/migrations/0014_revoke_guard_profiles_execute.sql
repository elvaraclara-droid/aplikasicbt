-- =============================================================================
-- 0014_revoke_guard_profiles_execute.sql
-- Revokes direct PostgREST RPC execute access on the trigger helper function.
-- Triggers continue executing SECURITY DEFINER safely under table owner rules.
-- =============================================================================

REVOKE ALL ON FUNCTION public.guard_profiles_sensitive_columns()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_profiles_sensitive_columns()
  TO postgres, service_role;
