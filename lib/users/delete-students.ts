import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAuditLog } from "@/lib/security/audit";
import { evaluateStudentDeletion } from "@/lib/users/student-deletion-guard";
import type { UserRole } from "@/types/database";

export const MAX_STUDENTS_PER_DELETE_BATCH = 200;
const DELETE_CONCURRENCY = 12;

export interface DeleteStudentsResultOk {
  ok: true;
  deletedCount: number;
  deletedProfileIds: string[];
  failed: Array<{ profileId: string; username: string; reason: string }>;
}

export interface DeleteStudentsResultErr {
  ok: false;
  status: number;
  error: string;
  requiresForce?: boolean;
  attemptsCount?: number;
  studentsWithHistoryCount?: number;
}

export type DeleteStudentsResult = DeleteStudentsResultOk | DeleteStudentsResultErr;

/**
 * Permanently deletes one or more student accounts belonging to `schoolId`.
 * Deletes Supabase Auth users (which cascades `profiles` -> `students` -> exam data).
 */
export async function deleteSchoolStudents(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, "public", any>;
  schoolId: string;
  actorId: string;
  actorRole: UserRole;
  profileIds: string[];
  force: boolean;
}): Promise<DeleteStudentsResult> {
  const uniqueIds = [...new Set(params.profileIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { ok: false, status: 400, error: "Pilih minimal 1 akun siswa untuk dihapus." };
  }
  if (uniqueIds.length > MAX_STUDENTS_PER_DELETE_BATCH) {
    return {
      ok: false,
      status: 400,
      error: `Maksimal ${MAX_STUDENTS_PER_DELETE_BATCH} akun siswa dapat dihapus per permintaan.`,
    };
  }
  if (uniqueIds.includes(params.actorId)) {
    return { ok: false, status: 403, error: "Tidak dapat menghapus akun sendiri." };
  }

  const { data: targetProfiles, error: fetchErr } = await params.admin
    .from("profiles")
    .select("id, role, username, full_name")
    .eq("school_id", params.schoolId)
    .in("id", uniqueIds);

  if (fetchErr) {
    return { ok: false, status: 500, error: fetchErr.message };
  }

  const profiles = (targetProfiles || []) as Array<{
    id: string;
    role: string;
    username: string;
    full_name: string;
  }>;
  const studentProfiles = profiles.filter((p) => p.role === "student");
  const nonStudentCount = profiles.length - studentProfiles.length;
  const studentProfileIds = studentProfiles.map((p) => p.id);

  let attemptsCount = 0;
  let studentsWithHistoryCount = 0;

  if (studentProfileIds.length > 0 && nonStudentCount === 0) {
    const { data: studentRows } = await params.admin
      .from("students")
      .select("id, profile_id")
      .eq("school_id", params.schoolId)
      .in("profile_id", studentProfileIds);

    const studentIds = ((studentRows || []) as Array<{ id: string }>).map((s) => s.id);
    if (studentIds.length > 0) {
      const { data: attemptRows } = await params.admin
        .from("exam_attempts")
        .select("student_id")
        .eq("school_id", params.schoolId)
        .in("student_id", studentIds);

      const attempts = (attemptRows || []) as Array<{ student_id: string }>;
      attemptsCount = attempts.length;
      studentsWithHistoryCount = new Set(attempts.map((a) => a.student_id)).size;
    }
  }

  const guard = evaluateStudentDeletion({
    targetCount: studentProfiles.length,
    nonStudentCount,
    attemptsCount,
    studentsWithHistoryCount,
    force: params.force,
  });

  if (!guard.allowed) {
    return {
      ok: false,
      status: guard.status,
      error: guard.error,
      requiresForce: guard.requiresForce,
      attemptsCount: guard.attemptsCount,
      studentsWithHistoryCount: guard.studentsWithHistoryCount,
    };
  }

  await params.admin
    .from("user_sessions")
    .delete()
    .eq("school_id", params.schoolId)
    .in("user_id", studentProfileIds);

  const deletedProfileIds: string[] = [];
  const deletedUsernames: string[] = [];
  const failed: Array<{ profileId: string; username: string; reason: string }> = [];

  for (let i = 0; i < studentProfiles.length; i += DELETE_CONCURRENCY) {
    const chunk = studentProfiles.slice(i, i + DELETE_CONCURRENCY);
    await Promise.all(
      chunk.map(async (profile) => {
        const { error: authDelErr } = await params.admin.auth.admin.deleteUser(profile.id);
        if (!authDelErr) {
          deletedProfileIds.push(profile.id);
          deletedUsernames.push(profile.username);
          return;
        }

        // If auth record is already missing, fall back to direct scoped profile delete
        if (authDelErr.status === 404 || /not found/i.test(authDelErr.message)) {
          const { error: profDelErr } = await params.admin
            .from("profiles")
            .delete()
            .eq("id", profile.id)
            .eq("school_id", params.schoolId)
            .eq("role", "student");
          if (!profDelErr) {
            deletedProfileIds.push(profile.id);
            deletedUsernames.push(profile.username);
            return;
          }
          failed.push({
            profileId: profile.id,
            username: profile.username,
            reason: profDelErr.message,
          });
          return;
        }

        failed.push({
          profileId: profile.id,
          username: profile.username,
          reason: authDelErr.message,
        });
      })
    );
  }

  if (deletedProfileIds.length > 0) {
    await recordAuditLog({
      schoolId: params.schoolId,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: "SCHOOL_STUDENTS_DELETED",
      entityType: "students",
      metadata: {
        deleted_count: deletedProfileIds.length,
        failed_count: failed.length,
        forced: params.force,
        attempts_cascade_count: attemptsCount,
        sample_usernames: deletedUsernames.slice(0, 10),
      },
    });
  }

  if (deletedProfileIds.length === 0 && failed.length > 0) {
    return {
      ok: false,
      status: 500,
      error: failed[0].reason || "Gagal menghapus akun siswa",
    };
  }

  return {
    ok: true,
    deletedCount: deletedProfileIds.length,
    deletedProfileIds,
    failed,
  };
}
