import { NextResponse, type NextRequest } from "next/server";
import {
  attachStudentExamAuthCookie,
  isAttemptSessionSuperseded,
  requireFastStudentExamSession,
  requireRoleApi,
} from "@/lib/auth/session";
import { EXAM_AUTH_COOKIE_NAME } from "@/lib/auth/signed-token";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  getSanitizedExamPayload,
  submitStudentAttempt,
} from "@/services/exam-attempt.service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const auth = await requireRoleApi(["student"]);
  if (!auth.ok) return auth.response;

  const { attemptId } = await context.params;
  try {
    const payload = await getSanitizedExamPayload(attemptId, auth.ctx.userId);
    const antiCheat = (payload.exam?.anti_cheat_config || {}) as Record<string, unknown>;
    const reqSessionTokenId =
      auth.ctx.sessionTokenId || request.cookies.get("cbt_session_token_id")?.value || null;

    if (
      isAttemptSessionSuperseded({
        attemptActiveSessionTokenId: payload.attempt.active_session_token_id,
        requestSessionTokenId: reqSessionTokenId,
        allowMultipleSessions: Boolean(antiCheat.allow_multiple_sessions),
      })
    ) {
      return NextResponse.json(
        { error: "Sesi ujian ini telah diambil alih oleh login perangkat lain." },
        { status: 401 }
      );
    }

    const response = NextResponse.json(payload);
    if (reqSessionTokenId && !request.cookies.get(EXAM_AUTH_COOKIE_NAME)?.value) {
      attachStudentExamAuthCookie(response, {
        userId: auth.ctx.userId,
        sessionTokenId: reqSessionTokenId,
      });
    }
    return response;
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  // Server-authoritative heartbeat & status sync using fast local HMAC session verification
  const auth = await requireFastStudentExamSession(request);
  if (!auth.ok) return auth.response;

  const { attemptId } = await context.params;
  const admin = createSupabaseAdminClient();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: student } = await admin
    .from("students")
    .select("id")
    .eq("profile_id", auth.ctx.userId)
    .single();

  if (!student) {
    return NextResponse.json({ error: "Siswa tidak ditemukan" }, { status: 404 });
  }

  const { data: attempt } = await admin
    .from("exam_attempts")
    .select("*")
    .eq("id", attemptId)
    .eq("student_id", student.id)
    .single();

  if (!attempt) {
    return NextResponse.json({ error: "Attempt tidak ditemukan" }, { status: 404 });
  }

  const [{ data: exam }, { data: session }] = await Promise.all([
    admin
      .from("exams")
      .select("status, anti_cheat_config")
      .eq("id", attempt.exam_id)
      .maybeSingle(),
    admin
      .from("exam_sessions")
      .select("status")
      .eq("id", attempt.session_id)
      .maybeSingle(),
  ]);

  const antiCheat = (exam?.anti_cheat_config || {}) as Record<string, unknown>;
  const reqSessionTokenId =
    auth.ctx.sessionTokenId || request.cookies.get("cbt_session_token_id")?.value || null;

  if (
    isAttemptSessionSuperseded({
      attemptActiveSessionTokenId: attempt.active_session_token_id,
      requestSessionTokenId: reqSessionTokenId,
      allowMultipleSessions: Boolean(antiCheat.allow_multiple_sessions),
    })
  ) {
    return NextResponse.json(
      { error: "Sesi ini digantikan oleh login perangkat lain." },
      { status: 401 }
    );
  }

  const isExamPaused = exam?.status === "paused" || session?.status === "paused";
  const isAttemptLocked = ["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL"].includes(
    attempt.status
  );
  const isPaused = isExamPaused || isAttemptLocked;

  // Server deadline enforcement: auto-submit when time expires (only if not paused)
  if (
    !isPaused &&
    !["SUBMITTED", "TERMINATED"].includes(attempt.status) &&
    attempt.deadline_at &&
    now >= new Date(attempt.deadline_at)
  ) {
    await submitStudentAttempt({
      attemptId: attempt.id,
      studentProfileId: auth.ctx.userId,
      reason: "Waktu ujian berakhir (ditutup otomatis oleh server)",
      autoSubmittedByTimeout: true,
    });
    return NextResponse.json({
      attemptStatus: "SUBMITTED",
      examPaused: false,
      serverNow: nowIso,
      remainingSeconds: 0,
      autoSubmitted: true,
      sessionRevoked: false,
    });
  }

  if (!["SUBMITTED", "TERMINATED"].includes(attempt.status)) {
    const { error: hbErr } = await admin
      .from("exam_attempts")
      .update({
        connection_status: "online",
        last_heartbeat_at: nowIso,
        server_timestamp: nowIso,
      })
      .eq("id", attempt.id)
      .not("status", "in", '("SUBMITTED","TERMINATED")');
    if (hbErr) {
      return NextResponse.json({ error: hbErr.message }, { status: 500 });
    }
  }

  const { data: announcements } = await admin
    .from("exam_announcements")
    .select("id, severity, title, message, server_timestamp")
    .eq("exam_id", attempt.exam_id)
    .eq("is_active", true)
    .or(`target_attempt_id.is.null,target_attempt_id.eq.${attempt.id}`)
    .order("server_timestamp", { ascending: false })
    .limit(5);

  const deadlineMs = attempt.deadline_at
    ? new Date(attempt.deadline_at).getTime()
    : now.getTime();
  const remainingSeconds =
    ["SUBMITTED", "TERMINATED"].includes(attempt.status)
      ? 0
      : isPaused
        ? Math.max(
            0,
            Math.floor(
              (deadlineMs - new Date(attempt.paused_at || now).getTime()) / 1000
            )
          )
        : Math.max(0, Math.floor((deadlineMs - now.getTime()) / 1000));

  return NextResponse.json({
    attemptStatus: attempt.status,
    examPaused: isExamPaused,
    deadlineAt: attempt.deadline_at,
    serverNow: nowIso,
    remainingSeconds,
    sessionRevoked: false,
    announcements: announcements || [],
  });
}
