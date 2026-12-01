-- =============================================================================
-- 0012_security_integrity_and_scaling.sql
-- Tahap 1 & 2 Database Hardening:
-- 1. Enforce active + status='active' checks inside private RLS helpers
-- 2. Protect profiles columns from PostgREST privilege escalation & isolate targeted announcements
-- 3. Remove image/svg+xml from public school-assets bucket (block stored SVG XSS)
-- 4. Deduplicate exam_supervisors nullable session_id assignments with partial unique index
-- 5. Harden save_student_answers_batch against post-submit races, deadlocks, and foreign questions
-- 6. Add atomic RPCs for rate-limiting, token usage quotas, security scoring, and >1000-row aggregations
-- =============================================================================

-- 1. Tighten private.* RLS helpers to verify BOTH is_active = TRUE and status = 'active'
CREATE OR REPLACE FUNCTION private.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = (SELECT auth.uid())
    AND is_active = TRUE
    AND status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.current_school_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT school_id
  FROM public.profiles
  WHERE id = (SELECT auth.uid())
    AND is_active = TRUE
    AND status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.current_student_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id
  FROM public.students s
  JOIN public.profiles p ON p.id = s.profile_id
  WHERE s.profile_id = (SELECT auth.uid())
    AND p.is_active = TRUE
    AND p.status = 'active'
    AND s.status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.current_teacher_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id
  FROM public.teachers t
  JOIN public.profiles p ON p.id = t.profile_id
  WHERE t.profile_id = (SELECT auth.uid())
    AND p.is_active = TRUE
    AND p.status = 'active'
    AND t.status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT role = 'super_admin'
      FROM public.profiles
      WHERE id = (SELECT auth.uid())
        AND is_active = TRUE
        AND status = 'active'
    ),
    FALSE
  );
$$;

CREATE OR REPLACE FUNCTION private.is_school_admin_of(p_school_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT role = 'school_admin' AND school_id = p_school_id
      FROM public.profiles
      WHERE id = (SELECT auth.uid())
        AND is_active = TRUE
        AND status = 'active'
    ),
    FALSE
  );
$$;

CREATE OR REPLACE FUNCTION private.is_teacher_for_subject(p_school_id UUID, p_subject_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.teacher_subjects ts
    JOIN public.teachers t ON t.id = ts.teacher_id
    JOIN public.profiles p ON p.id = t.profile_id
    WHERE t.profile_id = (SELECT auth.uid())
      AND p.is_active = TRUE
      AND p.status = 'active'
      AND t.status = 'active'
      AND ts.school_id = p_school_id
      AND ts.subject_id = p_subject_id
      AND ts.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION private.is_supervisor_for_exam(p_exam_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.exam_supervisors es
    JOIN public.profiles p ON p.id = es.supervisor_id
    WHERE es.exam_id = p_exam_id
      AND es.supervisor_id = (SELECT auth.uid())
      AND es.status = 'assigned'
      AND p.is_active = TRUE
      AND p.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION private.is_student_enrolled_in_exam(p_exam_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.exam_session_students ess
    JOIN public.students s ON s.id = ess.student_id
    JOIN public.profiles p ON p.id = s.profile_id
    WHERE ess.exam_id = p_exam_id
      AND s.profile_id = (SELECT auth.uid())
      AND ess.status = 'enrolled'
      AND s.status = 'active'
      AND p.is_active = TRUE
      AND p.status = 'active'
  );
$$;

-- 2. Harden RLS policies & prevent direct privilege escalation on profiles
ALTER POLICY profiles_update_own ON public.profiles
  TO authenticated
  USING (
    private.is_super_admin()
    OR (private.is_school_admin_of(school_id) AND role <> 'super_admin')
  )
  WITH CHECK (
    private.is_super_admin()
    OR (private.is_school_admin_of(school_id) AND role <> 'super_admin')
  );

CREATE OR REPLACE FUNCTION public.guard_profiles_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Allow database superuser/migrations, backend service_role, or active super_admin updates cleanly
  IF current_user IN ('postgres', 'service_role', 'supabase_admin')
     OR COALESCE(auth.role(), '') = 'service_role'
     OR private.is_super_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.auth_email IS DISTINCT FROM OLD.auth_email THEN
    RAISE EXCEPTION 'Forbidden update to protected profile attributes';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_sensitive ON public.profiles;
CREATE TRIGGER trg_profiles_guard_sensitive
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profiles_sensitive_columns();

-- Restrict targeted exam_announcements only to the targeted student
ALTER POLICY exam_announcements_select ON public.exam_announcements
  TO authenticated
  USING (
    private.is_super_admin()
    OR private.is_school_admin_of(school_id)
    OR (private.current_user_role() = 'supervisor' AND private.is_supervisor_for_exam(exam_id))
    OR (
      private.current_user_role() = 'student'
      AND private.is_student_enrolled_in_exam(exam_id)
      AND (
        target_attempt_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.exam_attempts ea
          WHERE ea.id = target_attempt_id
            AND ea.student_id = private.current_student_id()
        )
      )
    )
  );

-- Restrict school-assets public bucket to raster PNG/JPEG/WEBP (remove SVG XSS vector)
UPDATE storage.buckets
SET allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
WHERE id = 'school-assets';

-- 3. Fix exam_supervisors nullable session_id uniqueness
DO $$
BEGIN
  DELETE FROM public.exam_supervisors a
  USING public.exam_supervisors b
  WHERE a.session_id IS NULL
    AND b.session_id IS NULL
    AND a.exam_id = b.exam_id
    AND a.supervisor_id = b.supervisor_id
    AND a.ctid < b.ctid;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_supervisors_exam_wide_unique
  ON public.exam_supervisors(exam_id, supervisor_id)
  WHERE session_id IS NULL;

-- 4. Harden save_student_answers_batch: lock attempt, check writable status & deadline,
--    validate question membership, sort keys deterministically to prevent deadlocks, and mark online
CREATE OR REPLACE FUNCTION public.save_student_answers_batch(
  p_school_id UUID,
  p_exam_id UUID,
  p_session_id UUID,
  p_student_id UUID,
  p_attempt_id UUID,
  p_items JSONB,
  p_actor_id UUID
)
RETURNS TABLE (
  question_id UUID,
  answer_id UUID,
  persisted_version INTEGER,
  conflict_detected BOOLEAN,
  saved_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_attempt RECORD;
  v_exam_status public.exam_status;
  v_existing RECORD;
  v_now TIMESTAMPTZ := NOW();
  v_answer_id UUID;
  v_version INTEGER;
  v_question_id UUID;
  v_selected_option_id UUID;
  v_selected_option_ids UUID[];
  v_statement_answers JSONB;
  v_essay_answer TEXT;
  v_is_flagged BOOLEAN;
  v_is_answered BOOLEAN;
  v_answer_version INTEGER;
  v_idempotency_key VARCHAR(128);
  v_client_updated_at TIMESTAMPTZ;
  v_updated_attempt BOOLEAN := FALSE;
  v_question_valid BOOLEAN;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN;
  END IF;

  -- Lock parent attempt row first in deterministic hierarchy (attempt -> answers)
  SELECT ea.id, ea.status, ea.deadline_at, ea.question_sequence, e.status AS exam_status
  INTO v_attempt
  FROM public.exam_attempts ea
  JOIN public.exams e ON e.id = ea.exam_id
  WHERE ea.id = p_attempt_id
    AND ea.exam_id = p_exam_id
    AND ea.student_id = p_student_id
  FOR UPDATE OF ea;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ATTEMPT_NOT_FOUND';
  END IF;

  IF v_attempt.status IN ('SUBMITTED', 'TERMINATED', 'PAUSED', 'LOCKED', 'PENDING_SUPERVISOR_APPROVAL') THEN
    RAISE EXCEPTION 'ATTEMPT_NOT_WRITABLE:%', v_attempt.status;
  END IF;

  IF v_attempt.exam_status IN ('paused', 'completed', 'cancelled', 'archived') THEN
    RAISE EXCEPTION 'EXAM_NOT_WRITABLE:%', v_attempt.exam_status;
  END IF;

  IF v_attempt.deadline_at IS NOT NULL AND v_now > (v_attempt.deadline_at + INTERVAL '25 seconds') THEN
    RAISE EXCEPTION 'ATTEMPT_DEADLINE_EXPIRED';
  END IF;

  -- Iterate in ascending question_id order to guarantee deadlock-free lock acquisition
  FOR v_item IN
    SELECT elem.value
    FROM jsonb_array_elements(p_items) AS elem(value)
    ORDER BY NULLIF(elem.value->>'question_id', '')::UUID ASC
  LOOP
    v_question_id := (v_item->>'question_id')::UUID;

    -- Validate question belongs to this attempt's assigned sequence (or exam_questions fallback)
    IF jsonb_typeof(v_attempt.question_sequence) = 'array' AND jsonb_array_length(v_attempt.question_sequence) > 0 THEN
      SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(v_attempt.question_sequence) qid
        WHERE qid = v_question_id::TEXT
      ) INTO v_question_valid;
    ELSE
      SELECT EXISTS (
        SELECT 1
        FROM public.exam_questions eq
        WHERE eq.exam_id = p_exam_id
          AND eq.question_id = v_question_id
      ) INTO v_question_valid;
    END IF;

    IF NOT v_question_valid THEN
      CONTINUE;
    END IF;

    v_selected_option_id := NULLIF(v_item->>'selected_option_id', '')::UUID;
    v_selected_option_ids := ARRAY(
      SELECT DISTINCT jsonb_array_elements_text(COALESCE(v_item->'selected_option_ids', '[]'::jsonb))
    )::UUID[];
    v_statement_answers := COALESCE(v_item->'statement_answers', '{}'::jsonb);
    v_essay_answer := v_item->>'essay_answer';
    v_is_flagged := COALESCE((v_item->>'is_flagged')::BOOLEAN, FALSE);
    v_is_answered := COALESCE((v_item->>'is_answered')::BOOLEAN, FALSE);
    v_answer_version := GREATEST(1, COALESCE((v_item->>'answer_version')::INTEGER, 1));
    v_idempotency_key := LEFT(COALESCE(v_item->>'idempotency_key', ''), 128);

    BEGIN
      v_client_updated_at := COALESCE(NULLIF(v_item->>'client_updated_at', '')::TIMESTAMPTZ, v_now);
    EXCEPTION WHEN OTHERS THEN
      v_client_updated_at := v_now;
    END;

    -- 1. Idempotency key replay check
    SELECT sa.id, sa.answer_version, sa.server_timestamp
    INTO v_existing
    FROM public.student_answers sa
    WHERE sa.attempt_id = p_attempt_id
      AND sa.idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      question_id := v_question_id;
      answer_id := v_existing.id;
      persisted_version := v_existing.answer_version;
      conflict_detected := FALSE;
      saved_at := v_existing.server_timestamp;
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- 2. Lock target answer row to prevent stale overwrites
    SELECT sa.id, sa.answer_version, sa.server_timestamp, sa.status
    INTO v_existing
    FROM public.student_answers sa
    WHERE sa.attempt_id = p_attempt_id
      AND sa.question_id = v_question_id
    FOR UPDATE;

    IF FOUND THEN
      IF v_existing.status = 'locked' OR v_answer_version < v_existing.answer_version THEN
        question_id := v_question_id;
        answer_id := v_existing.id;
        persisted_version := v_existing.answer_version;
        conflict_detected := TRUE;
        saved_at := v_existing.server_timestamp;
        RETURN NEXT;
        CONTINUE;
      END IF;

      UPDATE public.student_answers
      SET
        selected_option_id = v_selected_option_id,
        selected_option_ids = COALESCE(v_selected_option_ids, '{}'),
        statement_answers = v_statement_answers,
        essay_answer = v_essay_answer,
        is_flagged = v_is_flagged,
        is_answered = v_is_answered,
        answer_version = GREATEST(v_existing.answer_version + 1, v_answer_version),
        idempotency_key = v_idempotency_key,
        client_updated_at = v_client_updated_at,
        server_timestamp = v_now,
        updated_by = p_actor_id
      WHERE id = v_existing.id
      RETURNING id, answer_version INTO v_answer_id, v_version;
    ELSE
      INSERT INTO public.student_answers (
        school_id, exam_id, session_id, student_id, attempt_id, question_id,
        selected_option_id, selected_option_ids, statement_answers, essay_answer,
        is_flagged, is_answered, answer_version, idempotency_key,
        client_updated_at, server_timestamp, created_by, updated_by
      )
      VALUES (
        p_school_id, p_exam_id, p_session_id, p_student_id, p_attempt_id, v_question_id,
        v_selected_option_id, COALESCE(v_selected_option_ids, '{}'), v_statement_answers, v_essay_answer,
        v_is_flagged, v_is_answered, v_answer_version, v_idempotency_key,
        v_client_updated_at, v_now, p_actor_id, p_actor_id
      )
      RETURNING id, answer_version INTO v_answer_id, v_version;
    END IF;

    v_updated_attempt := TRUE;
    question_id := v_question_id;
    answer_id := v_answer_id;
    persisted_version := v_version;
    conflict_detected := FALSE;
    saved_at := v_now;
    RETURN NEXT;
  END LOOP;

  IF v_updated_attempt THEN
    UPDATE public.exam_attempts
    SET last_saved_at = v_now,
        last_heartbeat_at = v_now,
        connection_status = 'online',
        server_timestamp = v_now
    WHERE id = p_attempt_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.save_student_answers_batch(
  UUID, UUID, UUID, UUID, UUID, JSONB, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_student_answers_batch(
  UUID, UUID, UUID, UUID, UUID, JSONB, UUID
) TO service_role;

-- 5. Atomic Rate-Limit Failure Recorder
CREATE OR REPLACE FUNCTION public.increment_rate_limit_failure(
  p_rate_key VARCHAR,
  p_max_failures INTEGER DEFAULT 5,
  p_window_minutes INTEGER DEFAULT 15,
  p_lockout_minutes INTEGER DEFAULT 15
)
RETURNS TABLE (
  allowed BOOLEAN,
  remaining_attempts INTEGER,
  locked_until TIMESTAMPTZ,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_window_start TIMESTAMPTZ := v_now - make_interval(mins => GREATEST(1, p_window_minutes));
  v_count INTEGER;
  v_locked_until TIMESTAMPTZ;
  v_retry INTEGER := 0;
BEGIN
  INSERT INTO public.auth_rate_limits (
    rate_key, failure_count, first_failed_at, last_failed_at, locked_until, updated_at
  )
  VALUES (
    p_rate_key, 1, v_now, v_now, NULL, v_now
  )
  ON CONFLICT (rate_key) DO UPDATE
  SET
    failure_count = CASE
      WHEN auth_rate_limits.first_failed_at < v_window_start THEN 1
      ELSE auth_rate_limits.failure_count + 1
    END,
    first_failed_at = CASE
      WHEN auth_rate_limits.first_failed_at < v_window_start THEN v_now
      ELSE auth_rate_limits.first_failed_at
    END,
    last_failed_at = v_now,
    updated_at = v_now
  RETURNING auth_rate_limits.failure_count INTO v_count;

  IF v_count >= p_max_failures THEN
    v_locked_until := v_now + make_interval(mins => GREATEST(1, p_lockout_minutes));
    v_retry := GREATEST(1, p_lockout_minutes) * 60;
  ELSIF v_count >= 3 THEN
    v_retry := CASE WHEN v_count = 3 THEN 10 ELSE 30 END;
    v_locked_until := v_now + make_interval(secs => v_retry);
  ELSE
    v_locked_until := NULL;
  END IF;

  UPDATE public.auth_rate_limits
  SET locked_until = v_locked_until,
      updated_at = v_now
  WHERE rate_key = p_rate_key;

  allowed := v_count < p_max_failures AND v_locked_until IS NULL;
  remaining_attempts := GREATEST(0, p_max_failures - v_count);
  locked_until := v_locked_until;
  retry_after_seconds := v_retry;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_rate_limit_failure(VARCHAR, INTEGER, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_rate_limit_failure(VARCHAR, INTEGER, INTEGER, INTEGER)
  TO service_role;

-- 6. Atomic Exam Token Quota Claim RPC
CREATE OR REPLACE FUNCTION public.claim_exam_token_use(
  p_token_id UUID,
  p_increment BOOLEAN DEFAULT TRUE
)
RETURNS TABLE (
  allowed BOOLEAN,
  new_use_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row RECORD;
BEGIN
  SELECT id, status, usage_policy, max_uses, use_count, valid_from, valid_until
  INTO v_row
  FROM public.exam_tokens
  WHERE id = p_token_id
  FOR UPDATE;

  IF NOT FOUND OR v_row.status <> 'active' OR NOW() < v_row.valid_from OR NOW() > v_row.valid_until THEN
    allowed := FALSE;
    new_use_count := COALESCE(v_row.use_count, 0);
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.usage_policy = 'limited_uses' AND v_row.max_uses IS NOT NULL AND v_row.use_count >= v_row.max_uses THEN
    allowed := FALSE;
    new_use_count := v_row.use_count;
    RETURN NEXT;
    RETURN;
  END IF;

  IF p_increment THEN
    UPDATE public.exam_tokens
    SET use_count = v_row.use_count + 1,
        updated_at = NOW()
    WHERE id = p_token_id
    RETURNING use_count INTO new_use_count;
  ELSE
    new_use_count := v_row.use_count;
  END IF;

  allowed := TRUE;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_exam_token_use(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_exam_token_use(UUID, BOOLEAN) TO service_role;

-- 7. Atomic Security Violation Accumulator (eliminates concurrent event lost increments)
CREATE OR REPLACE FUNCTION public.record_security_violation_atomic(
  p_attempt_id UUID,
  p_points INTEGER
)
RETURNS TABLE (
  new_risk_score INTEGER,
  new_violation_count INTEGER,
  current_status public.attempt_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.exam_attempts
  SET
    risk_score = risk_score + GREATEST(0, COALESCE(p_points, 0)),
    violation_count = violation_count + CASE WHEN COALESCE(p_points, 0) > 0 THEN 1 ELSE 0 END,
    server_timestamp = NOW()
  WHERE id = p_attempt_id
  RETURNING risk_score, violation_count, status
  INTO new_risk_score, new_violation_count, current_status;

  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.record_security_violation_atomic(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_security_violation_atomic(UUID, INTEGER)
  TO service_role;

-- 8. Scalable SQL Aggregation RPCs (immune to PostgREST 1,000-row cap)
CREATE OR REPLACE FUNCTION public.get_exam_answered_counts(p_exam_id UUID)
RETURNS TABLE (
  attempt_id UUID,
  answered_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT sa.attempt_id, COUNT(*)::BIGINT AS answered_count
  FROM public.student_answers sa
  WHERE sa.exam_id = p_exam_id
    AND sa.is_answered = TRUE
  GROUP BY sa.attempt_id;
$$;

REVOKE ALL ON FUNCTION public.get_exam_answered_counts(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_exam_answered_counts(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.get_exam_item_analysis(p_exam_id UUID)
RETURNS TABLE (
  question_id UUID,
  total_responses BIGINT,
  correct_count BIGINT,
  average_score NUMERIC
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    ad.question_id,
    COUNT(*)::BIGINT AS total_responses,
    COUNT(*) FILTER (WHERE ad.is_correct = TRUE)::BIGINT AS correct_count,
    COALESCE(ROUND(AVG(ad.awarded_score)::NUMERIC, 2), 0) AS average_score
  FROM public.answer_details ad
  WHERE ad.exam_id = p_exam_id
  GROUP BY ad.question_id;
$$;

REVOKE ALL ON FUNCTION public.get_exam_item_analysis(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_exam_item_analysis(UUID) TO service_role;
