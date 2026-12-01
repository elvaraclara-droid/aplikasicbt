import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import { verifySupervisorAssignedToExam } from "@/lib/auth/tenant-scope";
import { gradeAttemptOnServer } from "@/services/grading.service";
import type { AttemptStatus, UserRole } from "@/types/database";

export type SupervisorActionCommand =
  | "WARNING_SENT"
  | "EXAM_PAUSED"
  | "RESUME_APPROVED"
  | "TIME_EXTENDED"
  | "EXAM_TERMINATED"
  | "MANUAL_FACE_APPROVED"
  | "MANUAL_FACE_REJECTED";

export async function executeSupervisorAction(params: {
  attemptId: string;
  actionType: SupervisorActionCommand;
  reason: string;
  extraMinutes?: number;
  actorId: string;
  actorRole: UserRole;
  actorSchoolId: string | null;
}) {
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 3) {
    throw new Error("Alasan tindakan pengawas wajib diisi (minimal 3 karakter).");
  }

  const admin = createSupabaseAdminClient();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: attempt, error: attemptErr } = await admin
    .from("exam_attempts")
    .select("*")
    .eq("id", params.attemptId)
    .single();

  if (attemptErr || !attempt) {
    throw new Error("Attempt siswa tidak ditemukan.");
  }

  if (params.actorRole !== "super_admin" && params.actorSchoolId !== attempt.school_id) {
    throw new Error("Anda tidak memiliki akses ke sekolah peserta ini.");
  }

  // Verify supervisor assignment & granular permissions (supports multi-session assignments cleanly)
  if (params.actorRole === "supervisor") {
    const perms = await verifySupervisorAssignedToExam(
      admin,
      params.actorId,
      attempt.exam_id,
      attempt.session_id
    );

    if (!perms.assigned) {
      throw new Error("Anda tidak ditugaskan sebagai pengawas untuk ujian ini.");
    }
    if (params.actionType === "RESUME_APPROVED" && !perms.canApproveResume) {
      throw new Error("Anda tidak memiliki izin menyetujui kelanjutan ujian.");
    }
    if (params.actionType === "TIME_EXTENDED" && !perms.canExtendTime) {
      throw new Error("Anda tidak memiliki izin menambah waktu ujian.");
    }
    if (params.actionType === "EXAM_TERMINATED" && !perms.canTerminateAttempt) {
      throw new Error("Anda tidak memiliki izin mengakhiri ujian siswa.");
    }
  }

  if (attempt.status === "SUBMITTED" || attempt.status === "TERMINATED") {
    throw new Error(`Attempt sudah berstatus final (${attempt.status}).`);
  }

  const statusBefore = attempt.status as AttemptStatus;
  let statusAfter: AttemptStatus = statusBefore;
  const updatePayload: Record<string, unknown> = {
    server_timestamp: nowIso,
    updated_by: params.actorId,
  };

  const previousDeadlineAt: string | null = attempt.deadline_at;
  let newDeadlineAt: string | null = attempt.deadline_at;
  let extraMinutesApplied = 0;

  switch (params.actionType) {
    case "WARNING_SENT": {
      statusAfter = statusBefore === "NORMAL" ? "WARNING" : statusBefore;
      updatePayload.status = statusAfter;
      updatePayload.warning_count = (attempt.warning_count || 0) + 1;

      const { error: annErr } = await admin.from("exam_announcements").insert({
        school_id: attempt.school_id,
        exam_id: attempt.exam_id,
        session_id: attempt.session_id,
        target_attempt_id: attempt.id,
        severity: "warning",
        title: "Peringatan dari Pengawas Ujian",
        message: trimmedReason,
        created_by: params.actorId,
      });
      if (annErr) throw new Error(annErr.message);
      break;
    }

    case "EXAM_PAUSED": {
      if (statusBefore === "PAUSED") {
        throw new Error("Attempt peserta sudah berstatus dijeda (PAUSED).");
      }
      statusAfter = "PAUSED";
      updatePayload.status = "PAUSED";
      updatePayload.paused_at = attempt.paused_at || nowIso;
      break;
    }

    case "RESUME_APPROVED": {
      if (
        ![
          "PAUSED",
          "LOCKED",
          "PENDING_SUPERVISOR_APPROVAL",
          "NEEDS_REVIEW",
          "WARNING",
        ].includes(statusBefore)
      ) {
        throw new Error(`Status ${statusBefore} tidak memerlukan persetujuan lanjutkan.`);
      }

      // Compute paused duration and restore remaining time fairly by advancing deadline_at
      let pausedSecondsToAdd = 0;
      const pausedAtMs = attempt.paused_at ? new Date(attempt.paused_at).getTime() : NaN;
      if (Number.isFinite(pausedAtMs)) {
        pausedSecondsToAdd = Math.max(
          0,
          Math.floor((now.getTime() - pausedAtMs) / 1000)
        );
      }

      if (attempt.deadline_at && Number.isFinite(pausedAtMs)) {
        const prevDeadlineMs = new Date(attempt.deadline_at).getTime();
        const remainingMsAtPause = Math.max(0, prevDeadlineMs - pausedAtMs);
        newDeadlineAt = new Date(now.getTime() + remainingMsAtPause).toISOString();
        updatePayload.deadline_at = newDeadlineAt;
      }

      statusAfter = "RESUMED";
      updatePayload.status = "RESUMED";
      updatePayload.paused_at = null;
      updatePayload.total_paused_seconds =
        (attempt.total_paused_seconds || 0) + pausedSecondsToAdd;

      const { error: annErr } = await admin.from("exam_announcements").insert({
        school_id: attempt.school_id,
        exam_id: attempt.exam_id,
        session_id: attempt.session_id,
        target_attempt_id: attempt.id,
        severity: "info",
        title: "Izin Melanjutkan Ujian Disetujui",
        message: `Pengawas mengizinkan Anda melanjutkan ujian: ${trimmedReason}`,
        created_by: params.actorId,
      });
      if (annErr) throw new Error(annErr.message);
      break;
    }

    case "TIME_EXTENDED": {
      const mins = Number(params.extraMinutes || 0);
      if (!Number.isInteger(mins) || mins < 1 || mins > 120) {
        throw new Error("Tambahan waktu harus antara 1 hingga 120 menit.");
      }
      extraMinutesApplied = mins;
      const baseDeadline = attempt.deadline_at
        ? new Date(attempt.deadline_at)
        : now;
      const extended = new Date(
        Math.max(baseDeadline.getTime(), now.getTime()) + mins * 60 * 1000
      );
      newDeadlineAt = extended.toISOString();
      updatePayload.deadline_at = newDeadlineAt;
      updatePayload.extra_minutes_granted = (attempt.extra_minutes_granted || 0) + mins;

      const { error: annErr } = await admin.from("exam_announcements").insert({
        school_id: attempt.school_id,
        exam_id: attempt.exam_id,
        session_id: attempt.session_id,
        target_attempt_id: attempt.id,
        severity: "info",
        title: `Tambahan Waktu +${mins} Menit`,
        message: trimmedReason,
        created_by: params.actorId,
      });
      if (annErr) throw new Error(annErr.message);
      break;
    }

    case "EXAM_TERMINATED": {
      statusAfter = "TERMINATED";
      updatePayload.status = "TERMINATED";
      updatePayload.connection_status = "offline";
      updatePayload.terminated_at = nowIso;
      updatePayload.termination_reason = trimmedReason;
      break;
    }

    case "MANUAL_FACE_APPROVED": {
      statusAfter =
        statusBefore === "LOGGED_IN"
          ? "NORMAL"
          : ["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL"].includes(statusBefore)
            ? "RESUMED"
            : statusBefore;
      updatePayload.face_verification_status = "manual_approved";
      updatePayload.status = statusAfter;
      if (attempt.paused_at && statusAfter === "RESUMED") {
        const pausedAtMs = new Date(attempt.paused_at).getTime();
        if (Number.isFinite(pausedAtMs)) {
          const pausedSecondsToAdd = Math.max(0, Math.floor((now.getTime() - pausedAtMs) / 1000));
          updatePayload.total_paused_seconds =
            (attempt.total_paused_seconds || 0) + pausedSecondsToAdd;
          if (attempt.deadline_at) {
            const remMs = Math.max(0, new Date(attempt.deadline_at).getTime() - pausedAtMs);
            newDeadlineAt = new Date(now.getTime() + remMs).toISOString();
            updatePayload.deadline_at = newDeadlineAt;
          }
        }
        updatePayload.paused_at = null;
      }
      break;
    }

    case "MANUAL_FACE_REJECTED": {
      statusAfter = "PAUSED";
      updatePayload.face_verification_status = "rejected";
      updatePayload.status = "PAUSED";
      updatePayload.paused_at = attempt.paused_at || nowIso;
      break;
    }
  }

  // Optimistic transition guard: never overwrite an attempt that became final concurrently
  const { data: updatedAttempt, error: updErr } = await admin
    .from("exam_attempts")
    .update(updatePayload)
    .eq("id", attempt.id)
    .not("status", "in", '("SUBMITTED","TERMINATED")')
    .select("*")
    .maybeSingle();

  if (updErr) {
    throw new Error(updErr.message || "Gagal memperbarui status attempt.");
  }
  if (!updatedAttempt) {
    throw new Error("Attempt baru saja selesai atau dihentikan sebelumnya.");
  }

  if (
    params.actionType === "MANUAL_FACE_APPROVED" ||
    params.actionType === "MANUAL_FACE_REJECTED"
  ) {
    const { error: faceErr } = await admin
      .from("face_verification_records")
      .update({
        status: params.actionType === "MANUAL_FACE_APPROVED" ? "manual_approved" : "rejected",
        verified_by: params.actorId,
        verification_note: trimmedReason,
      })
      .eq("attempt_id", attempt.id);
    if (faceErr) throw new Error(faceErr.message);
  }

  if (params.actionType === "EXAM_TERMINATED") {
    const { error: lockErr } = await admin
      .from("student_answers")
      .update({ status: "locked" })
      .eq("attempt_id", attempt.id);
    if (lockErr) throw new Error(lockErr.message);
    await gradeAttemptOnServer(attempt.id);
  }

  // Record immutable supervisor action
  const { data: actionRecord, error: actErr } = await admin
    .from("supervisor_actions")
    .insert({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      session_id: attempt.session_id,
      attempt_id: attempt.id,
      student_id: attempt.student_id,
      supervisor_id: params.actorId,
      action_type: params.actionType,
      status_before: statusBefore,
      status_after: statusAfter,
      reason: trimmedReason,
      extra_minutes: extraMinutesApplied,
      metadata: {
        actor_role: params.actorRole,
      },
    })
    .select("id")
    .single();

  if (actErr) {
    throw new Error(actErr.message || "Gagal mencatat aksi pengawas.");
  }

  if (
    [
      "RESUME_APPROVED",
      "TIME_EXTENDED",
      "EXAM_PAUSED",
      "EXAM_TERMINATED",
      "MANUAL_FACE_APPROVED",
      "MANUAL_FACE_REJECTED",
    ].includes(params.actionType)
  ) {
    await admin.from("supervisor_override_logs").insert({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      attempt_id: attempt.id,
      student_id: attempt.student_id,
      supervisor_id: params.actorId,
      supervisor_action_id: actionRecord?.id ?? null,
      override_type: params.actionType,
      previous_status: statusBefore,
      new_status: statusAfter,
      previous_deadline_at: previousDeadlineAt,
      new_deadline_at: newDeadlineAt,
      reason: trimmedReason,
    });
  }

  await recordAuditLog({
    schoolId: attempt.school_id,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: `SUPERVISOR_${params.actionType}`,
    entityType: "exam_attempts",
    entityId: attempt.id,
    metadata: {
      status_before: statusBefore,
      status_after: statusAfter,
      extra_minutes: extraMinutesApplied,
      reason: trimmedReason,
    },
  });

  return updatedAttempt;
}
