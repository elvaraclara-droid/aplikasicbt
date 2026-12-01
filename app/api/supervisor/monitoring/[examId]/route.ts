import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { verifySupervisorAssignedToExam } from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { fetchAllPagedRows } from "@/lib/supabase/paginate";
import { deriveParticipantMonitoringViewState } from "@/lib/exam/monitoring-status";
import { reconcileExamAttemptsAndResults } from "@/services/exam-reconcile.service";
import type { AttemptStatus } from "@/types/database";

const RECONCILE_COOLDOWN_MS = 15_000;
const lastReconcileAtByExam = new Map<string, number>();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ examId: string }> }
) {
  const auth = await requireRoleApi(["supervisor", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { examId } = await context.params;
  if (!z.string().uuid().safeParse(examId).success) {
    return NextResponse.json({ error: "ID ujian tidak valid" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  const { data: exam } = await admin
    .from("exams")
    .select("id, school_id, title, total_questions, duration_minutes, status, face_verification_enabled, subjects(name)")
    .eq("id", examId)
    .single();

  if (!exam) {
    return NextResponse.json({ error: "Ujian tidak ditemukan" }, { status: 404 });
  }

  if (auth.ctx.profile.role !== "super_admin" && exam.school_id !== auth.ctx.profile.school_id) {
    return NextResponse.json({ error: "Akses ditolak lintas sekolah" }, { status: 403 });
  }

  if (auth.ctx.profile.role === "supervisor") {
    const assignment = await verifySupervisorAssignedToExam(
      admin,
      auth.ctx.userId,
      examId
    );
    if (!assignment) {
      return NextResponse.json(
        { error: "Anda tidak ditugaskan untuk mengawasi ujian ini." },
        { status: 403 }
      );
    }
  }

  const statusFilter = request.nextUrl.searchParams.get("status");
  const search = request.nextUrl.searchParams.get("q")?.trim().toLowerCase() || "";
  const detailAttemptId = request.nextUrl.searchParams.get("attemptId");
  const forceReconcile = request.nextUrl.searchParams.get("reconcile") === "1";

  const nowMs = Date.now();
  const lastReconcileAt = lastReconcileAtByExam.get(examId) ?? 0;
  if (forceReconcile || nowMs - lastReconcileAt >= RECONCILE_COOLDOWN_MS) {
    if (lastReconcileAtByExam.size > 500) {
      lastReconcileAtByExam.clear();
    }
    lastReconcileAtByExam.set(examId, nowMs);
    await reconcileExamAttemptsAndResults(examId);
  }

  interface AttemptRow {
    id: string;
    student_id: string;
    status: AttemptStatus;
    connection_status: "online" | "offline" | "reconnecting";
    last_heartbeat_at: string | null;
    risk_level: string;
    risk_score: number;
    warning_count: number;
    violation_count: number;
    face_verification_status: string;
    started_at: string | null;
    deadline_at: string | null;
    last_saved_at: string | null;
  }
  interface EnrollmentMonitoringRow {
    student_id: string;
    session_id: string;
    exam_sessions?: { name?: string } | null;
    students?: {
      nis?: string;
      classes?: { name?: string } | null;
      profiles?: { full_name?: string; username?: string } | null;
    } | null;
  }

  const [enrollments, attempts, rpcAnswered] = await Promise.all([
    fetchAllPagedRows<EnrollmentMonitoringRow>((from, to) =>
      admin
        .from("exam_session_students")
        .select("student_id, session_id, exam_sessions(name, session_number), students(id, nis, classes(name), profiles!students_profile_id_fkey(full_name, username))")
        .eq("exam_id", examId)
        .eq("status", "enrolled")
        .order("id")
        .range(from, to) as unknown as PromiseLike<{
        data: EnrollmentMonitoringRow[] | null;
        error: { message: string } | null;
      }>
    ),
    fetchAllPagedRows<AttemptRow>((from, to) =>
      admin
        .from("exam_attempts")
        .select("*")
        .eq("exam_id", examId)
        .order("attempt_number", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{
        data: AttemptRow[] | null;
        error: { message: string } | null;
      }>
    ),
    admin.rpc("get_exam_answered_counts", { p_exam_id: examId }),
  ]);

  const answeredPerAttempt = new Map<string, number>();
  if (!rpcAnswered.error && Array.isArray(rpcAnswered.data)) {
    for (const row of rpcAnswered.data as Array<{
      attempt_id: string;
      answered_count: number | string;
    }>) {
      answeredPerAttempt.set(row.attempt_id, Number(row.answered_count || 0));
    }
  } else {
    const fallbackAnswers = await fetchAllPagedRows<{ attempt_id: string }>((from, to) =>
      admin
        .from("student_answers")
        .select("attempt_id")
        .eq("exam_id", examId)
        .eq("is_answered", true)
        .order("id")
        .range(from, to) as unknown as PromiseLike<{
        data: Array<{ attempt_id: string }> | null;
        error: { message: string } | null;
      }>
    );
    for (const row of fallbackAnswers) {
      answeredPerAttempt.set(row.attempt_id, (answeredPerAttempt.get(row.attempt_id) || 0) + 1);
    }
  }

  const latestAttemptByStudent = new Map<string, AttemptRow>();
  for (const att of (attempts || []) as AttemptRow[]) {
    if (!latestAttemptByStudent.has(att.student_id)) {
      latestAttemptByStudent.set(att.student_id, att);
    }
  }

  const now = Date.now();
  const participants = enrollments.map((enr) => {
    const att = latestAttemptByStudent.get(enr.student_id);
    const derived = deriveParticipantMonitoringViewState({
      attemptStatus: att ? att.status : "NOT_STARTED",
      storedConnectionStatus: att?.connection_status ?? null,
      lastHeartbeatAt: att?.last_heartbeat_at ?? null,
      startedAt: att?.started_at ?? null,
      examStatus: exam.status,
      nowMs: now,
    });
    const effectiveStatus = derived.effectiveStatus;
    const connStatus = derived.connectionStatus;

    return {
      attempt_id: att?.id || null,
      student_id: enr.student_id,
      student_name: enr.students?.profiles?.full_name || "Siswa",
      username: enr.students?.profiles?.username || "",
      nis: enr.students?.nis || "",
      class_name: enr.students?.classes?.name || "-",
      session_id: enr.session_id,
      session_name: enr.exam_sessions?.name || "Sesi",
      status: effectiveStatus,
      risk_level: att?.risk_level || "LOW",
      risk_score: att?.risk_score || 0,
      warning_count: att?.warning_count || 0,
      violation_count: att?.violation_count || 0,
      connection_status: connStatus,
      face_verification_status: att?.face_verification_status || "not_required",
      started_at: att?.started_at || null,
      deadline_at: att?.deadline_at || null,
      last_heartbeat_at: att?.last_heartbeat_at || null,
      last_saved_at: att?.last_saved_at || null,
      answered_count: att ? answeredPerAttempt.get(att.id) || 0 : 0,
      total_questions: exam.total_questions || 0,
    };
  });

  // Compute all 10 live monitoring metrics from BAGIAN 13
  const summary = {
    totalRegistered: participants.length,
    loggedIn: participants.filter((p) => p.status !== "NOT_STARTED").length,
    inProgress: participants.filter(
      (p) =>
        p.status !== "DISCONNECTED" &&
        p.connection_status !== "offline" &&
        ["NORMAL", "WARNING", "NEEDS_REVIEW", "RESUMED", "APPROVED_TO_RESUME"].includes(p.status)
    ).length,
    submitted: participants.filter((p) => p.status === "SUBMITTED").length,
    disconnected: participants.filter(
      (p) =>
        !["NOT_STARTED", "SUBMITTED", "TERMINATED"].includes(p.status) &&
        (p.status === "DISCONNECTED" || p.connection_status === "offline")
    ).length,
    warned: participants.filter((p) => p.status === "WARNING" || p.warning_count > 0).length,
    needsReview: participants.filter((p) => p.status === "NEEDS_REVIEW").length,
    paused: participants.filter((p) => p.status === "PAUSED" || p.status === "LOCKED").length,
    pendingApproval: participants.filter((p) => p.status === "PENDING_SUPERVISOR_APPROVAL").length,
    resumed: participants.filter((p) => p.status === "RESUMED").length,
  };

  let filtered = participants;
  if (statusFilter && statusFilter !== "ALL") {
    filtered = filtered.filter((p) => p.status === statusFilter);
  }
  if (search) {
    filtered = filtered.filter(
      (p) =>
        p.student_name.toLowerCase().includes(search) ||
        p.nis.toLowerCase().includes(search) ||
        (p.class_name || "").toLowerCase().includes(search)
    );
  }

  const returnAll = request.nextUrl.searchParams.get("all") === "1";
  const requestedPage = Number(request.nextUrl.searchParams.get("page") || "1");
  const requestedPageSize = Number(request.nextUrl.searchParams.get("pageSize") || "50");
  const totalFiltered = filtered.length;
  const pageSize = returnAll
    ? Math.max(totalFiltered, 1)
    : Number.isFinite(requestedPageSize)
      ? Math.max(10, Math.min(200, Math.floor(requestedPageSize)))
      : 50;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const page = returnAll
    ? 1
    : Number.isFinite(requestedPage)
      ? Math.max(1, Math.min(totalPages, Math.floor(requestedPage)))
      : 1;
  const pagedParticipants = returnAll
    ? filtered
    : filtered.slice((page - 1) * pageSize, page * pageSize);

  let detail = null;
  if (detailAttemptId && z.string().uuid().safeParse(detailAttemptId).success) {
    const [{ data: securityEvents }, { data: supervisorActions }, { data: faceRecords }] =
      await Promise.all([
        admin
          .from("exam_security_events")
          .select("*")
          .eq("attempt_id", detailAttemptId)
          .eq("exam_id", examId)
          .eq("school_id", exam.school_id)
          .order("server_timestamp", { ascending: false })
          .limit(50),
        admin
          .from("supervisor_actions")
          .select("*, profiles!supervisor_actions_supervisor_id_fkey(full_name)")
          .eq("attempt_id", detailAttemptId)
          .eq("exam_id", examId)
          .eq("school_id", exam.school_id)
          .order("server_timestamp", { ascending: false })
          .limit(50),
        admin
          .from("face_verification_records")
          .select("*")
          .eq("attempt_id", detailAttemptId)
          .eq("exam_id", examId)
          .eq("school_id", exam.school_id)
          .order("created_at", { ascending: false })
          .limit(5),
      ]);

    const signedFaceRecords = await Promise.all(
      (faceRecords || []).map(async (record) => {
        if (!record.snapshot_storage_path || record.deleted_at) {
          return { ...record, snapshot_signed_url: null };
        }
        const { data: signed } = await admin.storage
          .from("student-uploads")
          .createSignedUrl(record.snapshot_storage_path, 600);
        return {
          ...record,
          snapshot_signed_url: signed?.signedUrl || null,
        };
      })
    );

    detail = {
      securityEvents: securityEvents || [],
      supervisorActions: supervisorActions || [],
      faceRecords: signedFaceRecords,
    };
  }

  return NextResponse.json({
    exam,
    summary,
    participants: pagedParticipants,
    pagination: {
      page,
      pageSize,
      totalFiltered,
      totalPages,
    },
    detail,
    serverNow: new Date().toISOString(),
  });
}
