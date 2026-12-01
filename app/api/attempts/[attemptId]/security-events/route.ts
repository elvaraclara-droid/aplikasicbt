import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  isAttemptSessionSuperseded,
  requireFastStudentExamSession,
} from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  evaluateSecurityRisk,
  type SecurityEventType,
} from "@/lib/security/risk-engine";
import type { AntiCheatConfig, AttemptStatus } from "@/types/database";

const eventSchema = z.object({
  eventType: z.enum([
    "FULLSCREEN_EXIT",
    "TAB_SWITCH",
    "WINDOW_BLUR",
    "COPY_ATTEMPT",
    "CUT_ATTEMPT",
    "PASTE_ATTEMPT",
    "CONTEXT_MENU",
    "SHORTCUT_DETECTED",
    "MULTI_SESSION_DETECTED",
    "DISCONNECTED",
    "RECONNECTED",
    "FACE_CHECK_FAILED",
  ]),
  durationSeconds: z.number().int().min(0).max(86400).default(0),
  metadata: z.record(z.unknown()).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const auth = await requireFastStudentExamSession(request);
  if (!auth.ok) return auth.response;

  const { attemptId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = eventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Payload event tidak valid" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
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

  const { data: exam } = await admin
    .from("exams")
    .select("anti_cheat_config")
    .eq("id", attempt.exam_id)
    .single();

  const config = (exam?.anti_cheat_config || {}) as Partial<AntiCheatConfig>;
  const reqSessionTokenId =
    auth.ctx.sessionTokenId || request.cookies.get("cbt_session_token_id")?.value || null;

  if (
    isAttemptSessionSuperseded({
      attemptActiveSessionTokenId: attempt.active_session_token_id,
      requestSessionTokenId: reqSessionTokenId,
      allowMultipleSessions: Boolean(config.allow_multiple_sessions),
    })
  ) {
    return NextResponse.json(
      { error: "Sesi ujian telah digantikan login perangkat lain." },
      { status: 401 }
    );
  }

  if (["SUBMITTED", "TERMINATED"].includes(attempt.status)) {
    return NextResponse.json({ ok: true, attemptStatus: attempt.status });
  }

  // Evaluate violation baseline since the latest supervisor RESUME_APPROVED / MANUAL_FACE_APPROVED
  // so resumed students are not instantly re-locked on the first subsequent minor violation.
  let violationsSinceLastResume: number | null = null;
  const { data: lastApproval } = await admin
    .from("supervisor_actions")
    .select("server_timestamp")
    .eq("attempt_id", attempt.id)
    .in("action_type", ["RESUME_APPROVED", "MANUAL_FACE_APPROVED"])
    .order("server_timestamp", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lastApproval?.server_timestamp) {
    const { count: recentViolationCount } = await admin
      .from("exam_security_events")
      .select("id", { head: true, count: "exact" })
      .eq("attempt_id", attempt.id)
      .gt("risk_points", 0)
      .gt("server_timestamp", lastApproval.server_timestamp);
    violationsSinceLastResume = recentViolationCount ?? 0;
  }

  const initialEvaluation = evaluateSecurityRisk({
    currentRiskScore: attempt.risk_score || 0,
    currentViolationCount: attempt.violation_count || 0,
    violationsSinceLastResume,
    currentStatus: attempt.status as AttemptStatus,
    eventType: parsed.data.eventType as SecurityEventType,
    config,
  });

  // Atomically increment counters in DB first so concurrent Alt+Tab events do not drop increments
  let atomicRiskScore = initialEvaluation.newRiskScore;
  let atomicViolationCount = initialEvaluation.newViolationCount;
  let latestAttemptStatus = attempt.status as AttemptStatus;

  const { data: atomicRows, error: atomicErr } = await admin.rpc(
    "record_security_violation_atomic",
    {
      p_attempt_id: attempt.id,
      p_points: initialEvaluation.eventPoints,
    }
  );

  if (!atomicErr && Array.isArray(atomicRows) && atomicRows[0]) {
    const row = atomicRows[0] as {
      new_risk_score: number;
      new_violation_count: number;
      current_status: AttemptStatus;
    };
    atomicRiskScore = row.new_risk_score;
    atomicViolationCount = row.new_violation_count;
    latestAttemptStatus = row.current_status;
  }

  const effectiveAfterCount =
    violationsSinceLastResume !== null
      ? violationsSinceLastResume + (initialEvaluation.eventPoints > 0 ? 1 : 0)
      : atomicViolationCount;

  const finalEval = evaluateSecurityRisk({
    currentRiskScore: Math.max(0, atomicRiskScore - initialEvaluation.eventPoints),
    currentViolationCount: Math.max(0, atomicViolationCount - (initialEvaluation.eventPoints > 0 ? 1 : 0)),
    violationsSinceLastResume: Math.max(0, effectiveAfterCount - (initialEvaluation.eventPoints > 0 ? 1 : 0)),
    currentStatus: latestAttemptStatus,
    eventType: parsed.data.eventType as SecurityEventType,
    config,
  });

  const ipAddress =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const userAgent = request.headers.get("user-agent") || null;

  await admin.from("exam_security_events").insert({
    school_id: attempt.school_id,
    exam_id: attempt.exam_id,
    session_id: attempt.session_id,
    attempt_id: attempt.id,
    user_id: auth.ctx.userId,
    student_id: attempt.student_id,
    event_type: parsed.data.eventType,
    risk_level: finalEval.eventRiskLevel,
    risk_points: finalEval.eventPoints,
    duration_seconds: parsed.data.durationSeconds,
    occurrence_count: atomicViolationCount,
    metadata: {
      ...(parsed.data.metadata || {}),
      ip_address: ipAddress,
      user_agent: userAgent,
    },
  });

  const attemptUpdates: Record<string, unknown> = {
    risk_level: finalEval.newRiskLevel,
    server_timestamp: new Date().toISOString(),
  };

  if (atomicErr) {
    attemptUpdates.risk_score = atomicRiskScore;
    attemptUpdates.violation_count = atomicViolationCount;
  }

  if (parsed.data.eventType === "DISCONNECTED") {
    attemptUpdates.connection_status = "offline";
  } else if (parsed.data.eventType === "RECONNECTED") {
    attemptUpdates.connection_status = "online";
  }

  if (
    finalEval.nextStatus &&
    !["PAUSED", "LOCKED", "PENDING_SUPERVISOR_APPROVAL", "SUBMITTED", "TERMINATED"].includes(
      latestAttemptStatus
    )
  ) {
    attemptUpdates.status = finalEval.nextStatus;
    if (finalEval.nextStatus === "PENDING_SUPERVISOR_APPROVAL") {
      attemptUpdates.paused_at = new Date().toISOString();
    }
  }

  const { data: updatedAttempt } = await admin
    .from("exam_attempts")
    .update(attemptUpdates)
    .eq("id", attempt.id)
    .not("status", "in", '("SUBMITTED","TERMINATED")')
    .select("status, risk_level, risk_score, violation_count")
    .maybeSingle();

  return NextResponse.json({
    ok: true,
    attemptStatus: updatedAttempt?.status || latestAttemptStatus,
    riskLevel: updatedAttempt?.risk_level || finalEval.newRiskLevel,
    violationCount: updatedAttempt?.violation_count ?? atomicViolationCount,
    requiresSupervisorApproval: finalEval.requiresSupervisorApproval,
  });
}
