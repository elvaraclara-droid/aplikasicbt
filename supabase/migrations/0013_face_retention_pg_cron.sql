-- =============================================================================
-- 0013_face_retention_pg_cron.sql
-- Enables pg_cron (if permitted by Postgres role/plan) and schedules a daily
-- safety-net purge of biometric metadata past retention_expires_at + 7 days,
-- while giving /api/cron/cleanup-face priority window to delete Storage objects.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.cleanup_expired_face_records_overdue(
  p_grace_days INTEGER DEFAULT 7
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.face_verification_records
  SET snapshot_storage_path = NULL,
      deleted_at = NOW(),
      verification_note = COALESCE(verification_note, '') || ' [Auto-purged by retention schedule]'
  WHERE deleted_at IS NULL
    AND retention_expires_at <= (NOW() - make_interval(days => GREATEST(0, p_grace_days)));

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_face_records_overdue(INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_face_records_overdue(INTEGER)
  TO service_role, postgres;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule('cbt_face_retention_cleanup')
    WHERE EXISTS (
      SELECT 1 FROM cron.job WHERE jobname = 'cbt_face_retention_cleanup'
    );

    PERFORM cron.schedule(
      'cbt_face_retention_cleanup',
      '0 19 * * *',
      'SELECT public.cleanup_expired_face_records_overdue(7);'
    );
  END IF;
EXCEPTION
  WHEN insufficient_privilege OR undefined_file OR invalid_schema_name THEN
    RAISE NOTICE 'Skipping pg_cron job setup due to environment permissions';
END $$;
