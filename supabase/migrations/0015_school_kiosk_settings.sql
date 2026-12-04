-- =============================================================================
-- 0015_school_kiosk_settings.sql
-- Per-school Kiosk APK exit/unlock PIN table with strict admin-only RLS.
-- Kept separate from public.school_settings so students/teachers/anon cannot read it.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.school_kiosk_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL UNIQUE REFERENCES public.schools(id) ON DELETE CASCADE,
  kiosk_exit_pin VARCHAR(32) NOT NULL DEFAULT 'CBT2026'
    CHECK (char_length(btrim(kiosk_exit_pin)) BETWEEN 4 AND 32),
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_school_kiosk_settings_updated_at
  BEFORE UPDATE ON public.school_kiosk_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.school_kiosk_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.school_kiosk_settings FROM anon;

CREATE POLICY school_kiosk_settings_select ON public.school_kiosk_settings
  FOR SELECT TO authenticated
  USING (
    private.is_super_admin()
    OR private.is_school_admin_of(school_id)
  );

CREATE POLICY school_kiosk_settings_manage ON public.school_kiosk_settings
  FOR ALL TO authenticated
  USING (
    private.is_super_admin()
    OR private.is_school_admin_of(school_id)
  )
  WITH CHECK (
    private.is_super_admin()
    OR private.is_school_admin_of(school_id)
  );

INSERT INTO public.school_kiosk_settings (school_id, kiosk_exit_pin)
SELECT id, 'CBT2026'
FROM public.schools
ON CONFLICT (school_id) DO NOTHING;
