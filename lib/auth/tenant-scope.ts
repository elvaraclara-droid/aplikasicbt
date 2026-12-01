import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthenticatedContext } from "@/lib/auth/session";

export interface TeacherScopeResult {
  teacherId: string | null;
  subjectIds: string[];
}

export async function getTeacherScope(
  admin: SupabaseClient,
  userId: string
): Promise<TeacherScopeResult> {
  const { data: teacher } = await admin
    .from("teachers")
    .select("id")
    .eq("profile_id", userId)
    .maybeSingle();

  if (!teacher) {
    return { teacherId: null, subjectIds: [] };
  }

  const { data: assigned } = await admin
    .from("teacher_subjects")
    .select("subject_id")
    .eq("teacher_id", teacher.id)
    .eq("status", "active");

  return {
    teacherId: teacher.id,
    subjectIds: Array.from(new Set((assigned || []).map((a) => a.subject_id))),
  };
}

/**
 * Resolves school tenant scope: school-bound staff use their own `school_id`,
 * while `super_admin` can target a specific school ID explicitly.
 */
export function resolveTargetSchoolId(
  ctx: AuthenticatedContext,
  requestedSchoolId?: string | null
): string | null {
  if (ctx.profile.role === "super_admin") {
    return requestedSchoolId || ctx.profile.school_id || null;
  }
  return ctx.profile.school_id || null;
}

export function isSameSchoolOrSuperAdmin(
  ctx: AuthenticatedContext,
  entitySchoolId: string | null | undefined
): boolean {
  if (ctx.profile.role === "super_admin") return true;
  return Boolean(ctx.profile.school_id && entitySchoolId === ctx.profile.school_id);
}

export async function canTeacherAccessExam(
  admin: SupabaseClient,
  ctx: AuthenticatedContext,
  exam: { school_id: string; subject_id: string; created_by?: string | null }
): Promise<boolean> {
  if (!isSameSchoolOrSuperAdmin(ctx, exam.school_id)) return false;
  if (ctx.profile.role === "super_admin" || ctx.profile.role === "school_admin") {
    return true;
  }
  if (ctx.profile.role !== "teacher") return false;
  if (exam.created_by && exam.created_by === ctx.userId) return true;

  const scope = await getTeacherScope(admin, ctx.userId);
  return scope.subjectIds.includes(exam.subject_id);
}

export async function canTeacherAccessSubject(
  admin: SupabaseClient,
  ctx: AuthenticatedContext,
  schoolId: string,
  subjectId: string
): Promise<boolean> {
  if (!isSameSchoolOrSuperAdmin(ctx, schoolId)) return false;
  if (ctx.profile.role === "super_admin" || ctx.profile.role === "school_admin") {
    return true;
  }
  if (ctx.profile.role !== "teacher") return false;

  const scope = await getTeacherScope(admin, ctx.userId);
  return scope.subjectIds.includes(subjectId);
}

export async function verifySupervisorAssignedToExam(
  admin: SupabaseClient,
  supervisorUserId: string,
  examId: string,
  sessionId?: string | null
): Promise<{
  assigned: boolean;
  canExtendTime: boolean;
  canTerminateAttempt: boolean;
  canApproveResume: boolean;
}> {
  const { data: assignments } = await admin
    .from("exam_supervisors")
    .select("session_id, can_extend_time, can_terminate_attempt, can_approve_resume")
    .eq("exam_id", examId)
    .eq("supervisor_id", supervisorUserId)
    .eq("status", "assigned");

  const matching = (assignments || []).filter(
    (a) => !sessionId || a.session_id === null || a.session_id === sessionId
  );

  if (matching.length === 0) {
    return {
      assigned: false,
      canExtendTime: false,
      canTerminateAttempt: false,
      canApproveResume: false,
    };
  }

  return {
    assigned: true,
    canExtendTime: matching.some((m) => Boolean(m.can_extend_time)),
    canTerminateAttempt: matching.some((m) => Boolean(m.can_terminate_attempt)),
    canApproveResume: matching.some((m) => Boolean(m.can_approve_resume)),
  };
}
