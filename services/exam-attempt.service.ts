import "server-only";
import crypto from "crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import { loadSchoolBranding } from "@/lib/schools/logo";
import { buildAttemptQuestionOrder } from "@/lib/exams/question-selection";
import { gradeAttemptOnServer } from "@/services/grading.service";
import type {
  AttemptStatus,
  StudentExamQuestionDTO,
  StudentSavedAnswerState,
} from "@/types/database";

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function startOrResumeExamAttempt(params: {
  studentProfileId: string;
  examId: string;
  sessionId: string;
  tokenId?: string | null;
  sessionTokenId?: string | null;
}) {
  const admin = createSupabaseAdminClient();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: student } = await admin
    .from("students")
    .select("id, school_id, status")
    .eq("profile_id", params.studentProfileId)
    .single();

  if (!student || student.status !== "active") {
    throw new Error("Profil siswa tidak aktif.");
  }

  const [{ data: exam }, { data: session }, { data: enrollment }] =
    await Promise.all([
      admin
        .from("exams")
        .select("*")
        .eq("id", params.examId)
        .eq("school_id", student.school_id)
        .single(),
      admin
        .from("exam_sessions")
        .select("*")
        .eq("id", params.sessionId)
        .eq("exam_id", params.examId)
        .single(),
      admin
        .from("exam_session_students")
        .select("*")
        .eq("exam_id", params.examId)
        .eq("session_id", params.sessionId)
        .eq("student_id", student.id)
        .maybeSingle(),
    ]);

  if (!exam || !session || !enrollment || enrollment.status !== "enrolled") {
    throw new Error("Siswa tidak terdaftar pada ujian dan sesi tersebut.");
  }

  // Load existing attempts for this exam
  const { data: existingAttempts } = await admin
    .from("exam_attempts")
    .select("*")
    .eq("exam_id", exam.id)
    .eq("student_id", student.id)
    .order("attempt_number", { ascending: false });

  const openAttempt = (existingAttempts || []).find(
    (a) => !["SUBMITTED", "TERMINATED"].includes(a.status)
  );

  if (openAttempt) {
    if (exam.status === "cancelled" || exam.status === "completed" || exam.status === "archived") {
      throw new Error("Ujian telah selesai atau dibatalkan.");
    }

    if (
      exam.face_verification_enabled &&
      !["verified", "manual_approved", "manual_pending"].includes(
        openAttempt.face_verification_status
      )
    ) {
      return {
        attempt: openAttempt,
        requiresFaceVerification: true,
        serverNow: nowIso,
      };
    }

    if (
      exam.status === "paused" ||
      session.status === "paused" ||
      ["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL"].includes(openAttempt.status)
    ) {
      return {
        attempt: openAttempt,
        requiresFaceVerification: false,
        examPaused: exam.status === "paused" || session.status === "paused",
        serverNow: nowIso,
      };
    }

    const nextStatus: AttemptStatus =
      openAttempt.status === "APPROVED_TO_RESUME"
        ? "RESUMED"
        : openAttempt.status === "NOT_STARTED" ||
            openAttempt.status === "LOGGED_IN" ||
            openAttempt.status === "DISCONNECTED"
          ? "NORMAL"
          : (openAttempt.status as AttemptStatus);

    const { data: updatedAttempt } = await admin
      .from("exam_attempts")
      .update({
        status: nextStatus,
        connection_status: "online",
        last_heartbeat_at: nowIso,
        active_session_token_id:
          params.sessionTokenId || openAttempt.active_session_token_id,
        server_timestamp: nowIso,
      })
      .eq("id", openAttempt.id)
      .select("*")
      .single();

    return {
      attempt: updatedAttempt || openAttempt,
      requiresFaceVerification: false,
      serverNow: nowIso,
    };
  }

  // Starting a brand-new attempt requires active exam/session schedule & verified token
  if (
    !["scheduled", "active"].includes(exam.status) ||
    !["scheduled", "active"].includes(session.status)
  ) {
    throw new Error(`Ujian berstatus "${exam.status}" dan tidak dapat dimulai saat ini.`);
  }

  if (now < new Date(session.starts_at) || now > new Date(session.ends_at)) {
    throw new Error("Di luar jadwal waktu sesi ujian.");
  }

  if (!params.tokenId) {
    throw new Error("Token ujian yang terverifikasi diperlukan untuk memulai ujian.");
  }

  const { data: tokenRow } = await admin
    .from("exam_tokens")
    .select("id, status, valid_from, valid_until, exam_id, session_id")
    .eq("id", params.tokenId)
    .eq("exam_id", exam.id)
    .eq("session_id", session.id)
    .maybeSingle();

  if (
    !tokenRow ||
    tokenRow.status !== "active" ||
    now < new Date(tokenRow.valid_from) ||
    now > new Date(tokenRow.valid_until)
  ) {
    throw new Error("Token ujian tidak valid, sudah dicabut, atau kedaluwarsa.");
  }

  const latestAttempt = existingAttempts?.[0];
  if (latestAttempt?.status === "TERMINATED" && !enrollment.retake_allowed) {
    throw new Error("Ujian Anda sebelumnya telah dihentikan oleh Pengawas.");
  }

  const attemptCount = existingAttempts?.length || 0;
  const maxAllowed = exam.max_attempts + (enrollment.extra_attempts_granted || 0);
  const usingRetakeAllowance = attemptCount >= maxAllowed && Boolean(enrollment.retake_allowed);
  if (attemptCount >= maxAllowed && !enrollment.retake_allowed) {
    throw new Error("Batas percobaan ujian telah tercapai.");
  }

  const { data: examQuestions } = await admin
    .from("exam_questions")
    .select("question_id, question_order")
    .eq("exam_id", exam.id)
    .eq("school_id", student.school_id)
    .order("question_order", { ascending: true });

  if (!examQuestions || examQuestions.length === 0) {
    throw new Error("Ujian belum memiliki soal.");
  }

  const orderedQuestionIds = buildAttemptQuestionOrder({
    poolQuestionIds: examQuestions.map((q) => q.question_id),
    displayedCount: Number(exam.total_questions || 0),
    shuffleQuestions: Boolean(exam.shuffle_questions),
    randomInt: (max) => crypto.randomInt(0, max),
  });

  const { data: allOptions } = await admin
    .from("question_options")
    .select("id, question_id, sort_order")
    .eq("school_id", student.school_id)
    .in("question_id", orderedQuestionIds)
    .order("sort_order", { ascending: true });

  const optionSequences: Record<string, string[]> = {};
  for (const qId of orderedQuestionIds) {
    const qOpts = (allOptions || [])
      .filter((o) => o.question_id === qId)
      .map((o) => o.id);
    optionSequences[qId] = exam.shuffle_options ? shuffleArray(qOpts) : qOpts;
  }

  const durationDeadline = new Date(now.getTime() + exam.duration_minutes * 60 * 1000);
  const sessionEnd = new Date(session.ends_at);
  const effectiveDeadline =
    durationDeadline < sessionEnd ? durationDeadline : sessionEnd;

  const initialStatus: AttemptStatus = exam.face_verification_enabled
    ? "LOGGED_IN"
    : "NORMAL";

  const { data: created, error: createErr } = await admin
    .from("exam_attempts")
    .insert({
      school_id: student.school_id,
      exam_id: exam.id,
      session_id: session.id,
      student_id: student.id,
      token_id: tokenRow.id,
      attempt_number: attemptCount + 1,
      status: initialStatus,
      question_sequence: orderedQuestionIds,
      option_sequences: optionSequences,
      face_verification_status: exam.face_verification_enabled ? "pending" : "not_required",
      active_session_token_id: params.sessionTokenId ?? null,
      connection_status: "online",
      started_at: nowIso,
      deadline_at: effectiveDeadline.toISOString(),
      last_heartbeat_at: nowIso,
      server_timestamp: nowIso,
      created_by: params.studentProfileId,
      updated_by: params.studentProfileId,
    })
    .select("*")
    .single();

  if (createErr) {
    // Recover idempotently if concurrent start requests collided on unique attempt_number
    if (createErr.code === "23505") {
      const { data: raceAttempt } = await admin
        .from("exam_attempts")
        .select("*")
        .eq("exam_id", exam.id)
        .eq("student_id", student.id)
        .order("attempt_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (raceAttempt) {
        return {
          attempt: raceAttempt,
          requiresFaceVerification: Boolean(
            exam.face_verification_enabled &&
              !["verified", "manual_approved", "manual_pending"].includes(
                raceAttempt.face_verification_status
              )
          ),
          serverNow: nowIso,
        };
      }
    }
    throw new Error(createErr.message || "Gagal memulai sesi ujian.");
  }

  if (!created) {
    throw new Error("Gagal memulai sesi ujian.");
  }

  if (usingRetakeAllowance) {
    await admin
      .from("exam_session_students")
      .update({ retake_allowed: false, updated_by: params.studentProfileId })
      .eq("id", enrollment.id);
  }

  await admin.from("exam_activity_logs").insert({
    school_id: student.school_id,
    exam_id: exam.id,
    session_id: session.id,
    attempt_id: created.id,
    student_id: student.id,
    user_id: params.studentProfileId,
    activity_type: "ATTEMPT_STARTED",
    description: `Siswa memulai attempt #${created.attempt_number}`,
  });

  return {
    attempt: created,
    requiresFaceVerification: exam.face_verification_enabled,
    serverNow: nowIso,
  };
}

/**
 * Loads sanitized exam payload for student UI.
 * SECURITY INVARIANT: Never selects or sends is_correct, is_true, or explanation_html!
 */
export async function getSanitizedExamPayload(
  attemptId: string,
  studentProfileId: string
) {
  const admin = createSupabaseAdminClient();

  const { data: student } = await admin
    .from("students")
    .select("id, nis, nisn, class_id, profiles!students_profile_id_fkey(full_name)")
    .eq("profile_id", studentProfileId)
    .single();

  if (!student) {
    throw new Error("Data siswa tidak ditemukan.");
  }

  const { data: attempt } = await admin
    .from("exam_attempts")
    .select("*")
    .eq("id", attemptId)
    .eq("student_id", student.id)
    .single();

  if (!attempt) {
    throw new Error("Attempt ujian tidak ditemukan atau bukan milik Anda.");
  }

  const [
    { data: exam },
    { data: session },
    schoolBranding,
  ] = await Promise.all([
    admin
      .from("exams")
      .select(
        "id, title, description, duration_minutes, anti_cheat_config, face_verification_enabled, status, subject_id, subjects(name)"
      )
      .eq("id", attempt.exam_id)
      .eq("school_id", attempt.school_id)
      .single(),
    admin
      .from("exam_sessions")
      .select("id, name, session_number, starts_at, ends_at, status")
      .eq("id", attempt.session_id)
      .eq("exam_id", attempt.exam_id)
      .single(),
    loadSchoolBranding(admin, attempt.school_id),
  ]);

  if (!exam || !session) {
    throw new Error("Konfigurasi ujian tidak ditemukan.");
  }

  if (
    exam.face_verification_enabled &&
    !["verified", "manual_approved", "manual_pending"].includes(
      attempt.face_verification_status
    )
  ) {
    throw new Error("Verifikasi wajah wajib diselesaikan terlebih dahulu.");
  }

  const now = new Date();
  const isExamPaused = exam.status === "paused" || session.status === "paused";
  const isLockedState =
    isExamPaused ||
    ["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL", "TERMINATED", "SUBMITTED"].includes(
      attempt.status
    );

  const deadlineMs = attempt.deadline_at ? new Date(attempt.deadline_at).getTime() : now.getTime();
  const refTimeMs =
    isLockedState && attempt.paused_at
      ? new Date(attempt.paused_at).getTime()
      : now.getTime();
  const remainingSeconds =
    attempt.status === "SUBMITTED" || attempt.status === "TERMINATED"
      ? 0
      : Math.max(0, Math.floor((deadlineMs - refTimeMs) / 1000));

  const schoolSummary = schoolBranding
    ? {
        name: schoolBranding.name,
        code: schoolBranding.code,
        logo_url: schoolBranding.logoUrl,
      }
    : null;

  if (isLockedState) {
    const { data: publishedResult } =
      attempt.status === "SUBMITTED"
        ? await admin
            .from("exam_results")
            .select("percentage, is_passed, is_published")
            .eq("attempt_id", attempt.id)
            .eq("is_published", true)
            .maybeSingle()
        : { data: null };

    return {
      attempt,
      exam,
      session,
      student,
      school: schoolSummary,
      questions: [] as StudentExamQuestionDTO[],
      savedAnswers: [] as StudentSavedAnswerState[],
      examPaused: isExamPaused,
      publishedResult: publishedResult || null,
      serverNow: now.toISOString(),
      remainingSeconds,
    };
  }

  const sequence: string[] = Array.isArray(attempt.question_sequence)
    ? attempt.question_sequence
    : [];
  const optionSeqMap = (attempt.option_sequences || {}) as Record<string, string[]>;

  const [{ data: examQuestions }, { data: savedAnswers }] = await Promise.all([
    admin
      .from("exam_questions")
      .select("question_id, weight")
      .eq("exam_id", attempt.exam_id)
      .eq("school_id", attempt.school_id),
    admin
      .from("student_answers")
      .select(
        "question_id, selected_option_id, selected_option_ids, statement_answers, essay_answer, is_flagged, is_answered, answer_version, server_timestamp"
      )
      .eq("attempt_id", attempt.id),
  ]);

  const weightMap = new Map(
    (examQuestions || []).map((eq) => [eq.question_id, Number(eq.weight)])
  );

  // Explicit column projection: NEVER select non-sanitized answer key columns!
  const [{ data: questions }, { data: options }, { data: statements }, { data: media }] =
    sequence.length > 0
      ? await Promise.all([
          admin
            .from("questions")
            .select("id, question_type, stem_html, has_math")
            .eq("school_id", attempt.school_id)
            .in("id", sequence),
          admin
            .from("question_options")
            .select("id, question_id, option_label, content_html, sort_order")
            .eq("school_id", attempt.school_id)
            .in("question_id", sequence)
            .order("sort_order", { ascending: true }),
          admin
            .from("question_statements")
            .select("id, question_id, statement_html, weight, sort_order")
            .eq("school_id", attempt.school_id)
            .in("question_id", sequence)
            .order("sort_order", { ascending: true }),
          admin
            .from("question_media")
            .select(
              "id, question_id, media_type, bucket_name, storage_path, file_name, mime_type, caption"
            )
            .eq("school_id", attempt.school_id)
            .in("question_id", sequence)
            .eq("status", "active"),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];

  const questionLookup = new Map((questions || []).map((q) => [q.id, q]));

  // Cover full exam duration + 60m buffer and sign media URLs in parallel
  const mediaTtlSeconds = Math.max(
    3600,
    Math.min(86400, (Number(exam.duration_minutes) || 60) * 60 + 3600)
  );
  const signedMediaMap = new Map<string, string>();
  if (media && media.length > 0) {
    const signedResults = await Promise.all(
      media.map(async (m) => {
        const { data: signed } = await admin.storage
          .from(m.bucket_name)
          .createSignedUrl(m.storage_path, mediaTtlSeconds);
        return { id: m.id, url: signed?.signedUrl || "" };
      })
    );
    for (const item of signedResults) {
      if (item.url) signedMediaMap.set(item.id, item.url);
    }
  }

  const sanitizedQuestions: StudentExamQuestionDTO[] = [];
  sequence.forEach((qId, idx) => {
    const q = questionLookup.get(qId);
    if (!q) return;

    const rawOpts = (options || []).filter((o) => o.question_id === qId);
    const orderedOptIds = optionSeqMap[qId] || rawOpts.map((o) => o.id);
    const optMap = new Map(rawOpts.map((o) => [o.id, o]));
    const letters = ["A", "B", "C", "D", "E", "F"];
    const orderedOpts = orderedOptIds
      .map((id, optIdx) => {
        const opt = optMap.get(id);
        if (!opt) return null;
        return {
          id: opt.id,
          option_label: letters[optIdx] || opt.option_label,
          content_html: opt.content_html,
        };
      })
      .filter((o): o is NonNullable<typeof o> => Boolean(o));

    const qStatements = (statements || [])
      .filter((s) => s.question_id === qId)
      .map((s) => ({
        id: s.id,
        statement_html: s.statement_html,
        weight: Number(s.weight),
      }));

    const qMedia = (media || [])
      .filter((m) => m.question_id === qId)
      .map((m) => ({
        id: m.id,
        media_type: m.media_type as "image" | "audio" | "video" | "attachment",
        signed_url: signedMediaMap.get(m.id) || "",
        file_name: m.file_name,
        mime_type: m.mime_type,
        caption: m.caption,
      }));

    sanitizedQuestions.push({
      question_id: q.id,
      order_index: idx + 1,
      question_type: q.question_type,
      stem_html: q.stem_html,
      has_math: q.has_math,
      weight: weightMap.get(q.id) ?? 1,
      options: orderedOpts,
      statements: qStatements,
      media: qMedia,
    });
  });

  return {
    attempt,
    exam,
    session,
    student,
    school: schoolSummary,
    questions: sanitizedQuestions,
    savedAnswers: (savedAnswers || []) as StudentSavedAnswerState[],
    examPaused: false,
    publishedResult: null,
    serverNow: now.toISOString(),
    remainingSeconds,
  };
}

export async function submitStudentAttempt(params: {
  attemptId: string;
  studentProfileId: string;
  reason?: string;
  autoSubmittedByTimeout?: boolean;
}) {
  const admin = createSupabaseAdminClient();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: student } = await admin
    .from("students")
    .select("id")
    .eq("profile_id", params.studentProfileId)
    .single();

  if (!student) {
    throw new Error("Data siswa tidak ditemukan.");
  }

  const { data: attempt } = await admin
    .from("exam_attempts")
    .select("*")
    .eq("id", params.attemptId)
    .eq("student_id", student.id)
    .single();

  if (!attempt) {
    throw new Error("Attempt ujian tidak ditemukan.");
  }

  if (attempt.status === "SUBMITTED") {
    const { data: existingResult } = await admin
      .from("exam_results")
      .select("*")
      .eq("attempt_id", attempt.id)
      .maybeSingle();
    return { attempt, result: existingResult, alreadySubmitted: true };
  }

  if (attempt.status === "TERMINATED") {
    throw new Error("Ujian ini telah dihentikan oleh Pengawas dan tidak dapat dikirim.");
  }

  if (
    !params.autoSubmittedByTimeout &&
    ["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL", "LOGGED_IN", "NOT_STARTED"].includes(
      attempt.status
    )
  ) {
    throw new Error(
      `Ujian tidak dapat dikirim saat status "${attempt.status}". Hubungi Pengawas ruangan.`
    );
  }

  if (!params.autoSubmittedByTimeout) {
    const { data: examState } = await admin
      .from("exams")
      .select("status")
      .eq("id", attempt.exam_id)
      .maybeSingle();
    if (examState?.status === "paused") {
      throw new Error("Ujian sedang dijeda sementara oleh Pengawas/Admin.");
    }
  }

  const { data: updatedAttempt, error: updErr } = await admin
    .from("exam_attempts")
    .update({
      status: "SUBMITTED",
      connection_status: "offline",
      submitted_at: nowIso,
      server_timestamp: nowIso,
      updated_by: params.studentProfileId,
    })
    .eq("id", attempt.id)
    .not("status", "in", '("SUBMITTED","TERMINATED")')
    .select("*")
    .maybeSingle();

  if (updErr) {
    throw new Error(updErr.message || "Gagal menyelesaikan attempt.");
  }

  if (!updatedAttempt) {
    const { data: current } = await admin
      .from("exam_attempts")
      .select("*")
      .eq("id", attempt.id)
      .single();
    if (current?.status === "TERMINATED") {
      throw new Error("Ujian ini telah dihentikan oleh Pengawas.");
    }
    const { data: existingResult } = await admin
      .from("exam_results")
      .select("*")
      .eq("attempt_id", attempt.id)
      .maybeSingle();
    return { attempt: current || attempt, result: existingResult, alreadySubmitted: true };
  }

  const { error: lockErr } = await admin
    .from("student_answers")
    .update({ status: "locked" })
    .eq("attempt_id", attempt.id);
  if (lockErr) {
    throw new Error(lockErr.message);
  }

  const result = await gradeAttemptOnServer(attempt.id);

  await Promise.all([
    admin.from("exam_activity_logs").insert({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      session_id: attempt.session_id,
      attempt_id: attempt.id,
      student_id: attempt.student_id,
      user_id: params.studentProfileId,
      activity_type: params.autoSubmittedByTimeout
        ? "EXAM_AUTO_SUBMITTED_TIMEOUT"
        : "EXAM_SUBMITTED",
      description: params.reason || "Siswa mengirim ujian",
    }),
    recordAuditLog({
      schoolId: attempt.school_id,
      actorId: params.studentProfileId,
      actorRole: "student",
      action: "EXAM_ATTEMPT_SUBMITTED",
      entityType: "exam_attempts",
      entityId: attempt.id,
      metadata: {
        exam_id: attempt.exam_id,
        auto_timeout: Boolean(params.autoSubmittedByTimeout),
      },
    }),
  ]);

  return { attempt: updatedAttempt, result, alreadySubmitted: false };
}
