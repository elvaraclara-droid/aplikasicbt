import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { gradeAttemptOnServer } from "@/services/grading.service";

const DEADLINE_RECONCILE_GRACE_MS = 25_000;

/**
 * Reconciles finalized or expired attempts for an exam:
 * 1. Marks any `SUBMITTED` / `TERMINATED` rows as `connection_status = 'offline'`.
 * 2. Auto-submits non-paused open attempts whose `deadline_at` passed (beyond 25s grace)
 *    or open attempts if the exam itself is `completed`/`cancelled`/`archived`.
 * 3. Grades any `SUBMITTED` or `TERMINATED` attempt that does not yet have an `exam_results` row.
 */
export async function reconcileExamAttemptsAndResults(examId: string): Promise<void> {
  const admin = createSupabaseAdminClient();
  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const [{ data: exam }, { data: attempts }, { data: results }] = await Promise.all([
    admin.from("exams").select("id, status").eq("id", examId).maybeSingle(),
    admin
      .from("exam_attempts")
      .select(
        "id, school_id, exam_id, session_id, student_id, status, connection_status, deadline_at"
      )
      .eq("exam_id", examId),
    admin.from("exam_results").select("attempt_id").eq("exam_id", examId),
  ]);

  if (!exam || !attempts || attempts.length === 0) return;

  const existingResultAttemptIds = new Set(
    (results || []).map((r) => r.attempt_id)
  );
  const examClosed = ["completed", "cancelled", "archived"].includes(exam.status);

  // 1. Clean stale `online` flags left on terminal attempts
  const staleTerminalIds = attempts
    .filter(
      (a) =>
        (a.status === "SUBMITTED" || a.status === "TERMINATED") &&
        a.connection_status !== "offline"
    )
    .map((a) => a.id);

  if (staleTerminalIds.length > 0) {
    await admin
      .from("exam_attempts")
      .update({ connection_status: "offline" })
      .in("id", staleTerminalIds);
  }

  // 2. Finalize expired non-paused attempts (or non-terminal attempts if exam was closed)
  const attemptsToAutoSubmit = attempts.filter((a) => {
    if (["SUBMITTED", "TERMINATED"].includes(a.status)) return false;
    if (examClosed) return true;
    if (["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL"].includes(a.status)) {
      return false;
    }
    if (!a.deadline_at) return false;
    return nowMs > new Date(a.deadline_at).getTime() + DEADLINE_RECONCILE_GRACE_MS;
  });

  for (const att of attemptsToAutoSubmit) {
    const deadlineMs = att.deadline_at ? new Date(att.deadline_at).getTime() : nowMs;
    const clampedSubmitIso = new Date(Math.min(deadlineMs, nowMs)).toISOString();

    // Optimistic transition guard prevents concurrent polls/submissions from double-logging
    const { data: claimed, error: claimErr } = await admin
      .from("exam_attempts")
      .update({
        status: "SUBMITTED",
        connection_status: "offline",
        submitted_at: clampedSubmitIso,
        server_timestamp: nowIso,
      })
      .eq("id", att.id)
      .not("status", "in", '("SUBMITTED","TERMINATED")')
      .select("id")
      .maybeSingle();

    if (claimErr || !claimed) continue;

    await admin
      .from("student_answers")
      .update({ status: "locked" })
      .eq("attempt_id", att.id);

    await admin.from("exam_activity_logs").insert({
      school_id: att.school_id,
      exam_id: att.exam_id,
      session_id: att.session_id,
      attempt_id: att.id,
      student_id: att.student_id,
      activity_type: "EXAM_AUTO_SUBMITTED_TIMEOUT",
      description: examClosed
        ? "Ujian ditutup otomatis setelah ujian dinyatakan selesai"
        : "Waktu ujian berakhir (diselesaikan otomatis oleh server)",
    });

    try {
      await gradeAttemptOnServer(att.id);
      existingResultAttemptIds.add(att.id);
    } catch (err) {
      console.error(`[Reconcile] Failed grading attempt ${att.id}:`, err);
    }
  }

  // 3. Ensure every SUBMITTED or TERMINATED attempt has a graded `exam_results` row
  const ungradedTerminalAttempts = attempts.filter(
    (a) =>
      (a.status === "SUBMITTED" || a.status === "TERMINATED") &&
      !existingResultAttemptIds.has(a.id)
  );

  for (const att of ungradedTerminalAttempts) {
    try {
      await admin
        .from("student_answers")
        .update({ status: "locked" })
        .eq("attempt_id", att.id);
      await gradeAttemptOnServer(att.id);
    } catch (err) {
      console.error(`[Reconcile] Failed backfilling grade for ${att.id}:`, err);
    }
  }
}
