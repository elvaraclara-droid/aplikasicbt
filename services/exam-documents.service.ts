import "server-only";
import type { AuthenticatedContext } from "@/lib/auth/session";
import {
  canTeacherAccessExam,
  resolveTargetSchoolId,
  verifySupervisorAssignedToExam,
} from "@/lib/auth/tenant-scope";
import {
  formatLiveAttendanceStatus,
  resolveSafeTimeZone,
  sortPrintableParticipants,
  type PrintableClassInfo,
  type PrintableDocumentPayload,
  type PrintableDocumentType,
  type PrintableExamInfo,
  type PrintableParticipantRow,
  type PrintableSessionInfo,
} from "@/lib/documents/exam-documents";
import { publicEnv } from "@/lib/public-env";
import {
  downloadSchoolLogoAsset,
  getSchoolLogoPublicUrl,
  type SchoolLogoAsset,
} from "@/lib/schools/logo";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { fetchAllPagedRows } from "@/lib/supabase/paginate";

interface JoinedStudentRecord {
  id: string;
  nis: string;
  nisn: string | null;
  class_id: string | null;
  classes?:
    | { id?: string; name?: string; code?: string; grade_level?: string }
    | Array<{ id?: string; name?: string; code?: string; grade_level?: string }>
    | null;
  profiles?:
    | { username?: string; full_name?: string; is_active?: boolean }
    | Array<{ username?: string; full_name?: string; is_active?: boolean }>
    | null;
}

interface JoinedEnrollmentRecord {
  student_id: string;
  session_id: string;
  seat_number: string | null;
  exam_sessions?:
    | { id?: string; name?: string; session_number?: number; room_name?: string | null; starts_at?: string; ends_at?: string }
    | Array<{ id?: string; name?: string; session_number?: number; room_name?: string | null; starts_at?: string; ends_at?: string }>
    | null;
  students?: JoinedStudentRecord | JoinedStudentRecord[] | null;
}

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

export class DocumentServiceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function loadPrintableDocumentData(params: {
  ctx: AuthenticatedContext;
  docType: PrintableDocumentType;
  schoolId?: string | null;
  examId?: string | null;
  sessionId?: string | null;
  classId?: string | null;
  roomLabel?: string | null;
  includeLiveStatus?: boolean;
  requestedTimeZone?: string | null;
  withLogoAsset?: boolean;
}): Promise<{ payload: PrintableDocumentPayload; logoAsset: SchoolLogoAsset | null }> {
  const { ctx, docType } = params;
  const role = ctx.profile.role;

  if (!["super_admin", "school_admin", "teacher", "supervisor"].includes(role)) {
    throw new DocumentServiceError(403, "Anda tidak memiliki akses mencetak dokumen ujian.");
  }

  if (role === "supervisor" && docType !== "attendance") {
    throw new DocumentServiceError(
      403,
      "Pengawas hanya berwenang mencetak Daftar Hadir peserta ujian."
    );
  }

  const admin = createSupabaseAdminClient();
  let schoolId = resolveTargetSchoolId(ctx, params.schoolId);

  let examInfo: PrintableExamInfo | null = null;
  let sessionInfo: PrintableSessionInfo | null = null;

  if (params.examId) {
    const { data: exam } = await admin
      .from("exams")
      .select(
        "id, school_id, subject_id, created_by, title, exam_date, starts_at, ends_at, duration_minutes, subjects(name)"
      )
      .eq("id", params.examId)
      .maybeSingle();

    if (!exam) {
      throw new DocumentServiceError(404, "Ujian tidak ditemukan.");
    }

    if (role !== "super_admin" && exam.school_id !== schoolId) {
      throw new DocumentServiceError(403, "Akses ditolak lintas sekolah.");
    }

    if (!schoolId) {
      schoolId = exam.school_id;
    }

    if (role === "supervisor") {
      const sup = await verifySupervisorAssignedToExam(admin, ctx.userId, exam.id);
      if (!sup.assigned) {
        throw new DocumentServiceError(403, "Anda tidak ditugaskan pada ujian ini.");
      }
    } else if (role === "teacher") {
      const allowed = await canTeacherAccessExam(admin, ctx, exam);
      if (!allowed) {
        throw new DocumentServiceError(403, "Anda tidak memiliki kewenangan pada ujian ini.");
      }
    }

    const subj = firstRelation(
      exam.subjects as { name?: string } | Array<{ name?: string }> | null
    );
    examInfo = {
      id: exam.id,
      title: exam.title,
      subjectName: subj?.name || "-",
      examDate: exam.exam_date,
      startsAt: exam.starts_at,
      endsAt: exam.ends_at,
      durationMinutes: Number(exam.duration_minutes || 0),
    };

    if (params.sessionId) {
      const { data: sess } = await admin
        .from("exam_sessions")
        .select("id, name, session_number, room_name, starts_at, ends_at")
        .eq("id", params.sessionId)
        .eq("exam_id", exam.id)
        .maybeSingle();

      if (!sess) {
        throw new DocumentServiceError(404, "Sesi ujian tidak ditemukan.");
      }

      sessionInfo = {
        id: sess.id,
        name: sess.name,
        sessionNumber: Number(sess.session_number || 1),
        roomName: sess.room_name || null,
        startsAt: sess.starts_at,
        endsAt: sess.ends_at,
      };
    }
  } else if (role === "supervisor" || role === "teacher") {
    throw new DocumentServiceError(
      400,
      "Pilih ujian terlebih dahulu untuk mencetak dokumen ini."
    );
  }

  if (!schoolId) {
    throw new DocumentServiceError(400, "school_id diperlukan.");
  }

  const [{ data: schoolRow }, { data: settingsRow }, { data: allClasses }] =
    await Promise.all([
      admin
        .from("schools")
        .select("id, name, code, city, address, npsn, logo_path")
        .eq("id", schoolId)
        .single(),
      admin
        .from("school_settings")
        .select("timezone")
        .eq("school_id", schoolId)
        .maybeSingle(),
      admin
        .from("classes")
        .select("id, name, code, grade_level")
        .eq("school_id", schoolId)
        .eq("status", "active")
        .order("grade_level")
        .order("name"),
    ]);

  if (!schoolRow) {
    throw new DocumentServiceError(404, "Data sekolah tidak ditemukan.");
  }

  const availableClasses: PrintableClassInfo[] = (allClasses || []).map((c) => ({
    id: c.id,
    name: c.name,
    code: c.code,
    gradeLevel: c.grade_level,
  }));

  const targetClass = params.classId
    ? availableClasses.find((c) => c.id === params.classId) || null
    : null;

  if (params.classId && !targetClass) {
    throw new DocumentServiceError(404, "Kelas tidak ditemukan pada sekolah ini.");
  }

  let participants: PrintableParticipantRow[] = [];

  if (examInfo) {
    const [enrollments, attempts] = await Promise.all([
      fetchAllPagedRows<JoinedEnrollmentRecord>((from, to) => {
        let q = admin
          .from("exam_session_students")
          .select(
            "student_id, session_id, seat_number, exam_sessions(id, name, session_number, room_name, starts_at, ends_at), students(id, nis, nisn, class_id, classes(id, name, code, grade_level), profiles!students_profile_id_fkey(username, full_name, is_active))"
          )
          .eq("exam_id", examInfo.id)
          .eq("school_id", schoolId)
          .eq("status", "enrolled")
          .order("id")
          .range(from, to);

        if (sessionInfo) {
          q = q.eq("session_id", sessionInfo.id);
        }
        return q as unknown as PromiseLike<{
          data: JoinedEnrollmentRecord[] | null;
          error: { message: string } | null;
        }>;
      }),
      params.includeLiveStatus
        ? fetchAllPagedRows<{
            student_id: string;
            status: string;
            attempt_number: number;
          }>((from, to) =>
            admin
              .from("exam_attempts")
              .select("student_id, status, attempt_number")
              .eq("exam_id", examInfo.id)
              .order("attempt_number", { ascending: false })
              .range(from, to) as unknown as PromiseLike<{
              data: Array<{ student_id: string; status: string; attempt_number: number }> | null;
              error: { message: string } | null;
            }>
          )
        : Promise.resolve([]),
    ]);

    const latestAttemptStatus = new Map<string, string>();
    for (const att of attempts) {
      if (!latestAttemptStatus.has(att.student_id)) {
        latestAttemptStatus.set(att.student_id, att.status);
      }
    }

    const mapped: PrintableParticipantRow[] = [];
    for (const enr of enrollments) {
      const student = firstRelation(enr.students);
      if (!student) continue;
      if (targetClass && student.class_id !== targetClass.id) continue;
      const profile = firstRelation(student.profiles);
      if (profile && profile.is_active === false) continue;

      const cls = firstRelation(student.classes);
      const sess = firstRelation(enr.exam_sessions);
      const rawStatus = latestAttemptStatus.get(enr.student_id) ?? null;

      mapped.push({
        studentId: student.id,
        nis: student.nis || "-",
        nisn: student.nisn || null,
        username: profile?.username || "-",
        fullName: profile?.full_name || "Siswa",
        classId: student.class_id || null,
        className: cls?.name || "-",
        classCode: cls?.code || "-",
        sessionId: sess?.id || enr.session_id || null,
        sessionName: sess?.name || null,
        roomName: sess?.room_name || null,
        seatNumber: enr.seat_number || null,
        attemptStatus: params.includeLiveStatus
          ? formatLiveAttendanceStatus(rawStatus)
          : null,
      });
    }

    participants = sortPrintableParticipants(mapped);
  } else {
    const students = await fetchAllPagedRows<JoinedStudentRecord>((from, to) => {
      let q = admin
        .from("students")
        .select(
          "id, nis, nisn, class_id, classes(id, name, code, grade_level), profiles!students_profile_id_fkey(username, full_name, is_active)"
        )
        .eq("school_id", schoolId)
        .eq("status", "active")
        .order("nis")
        .range(from, to);

      if (targetClass) {
        q = q.eq("class_id", targetClass.id);
      }
      return q as unknown as PromiseLike<{
        data: JoinedStudentRecord[] | null;
        error: { message: string } | null;
      }>;
    });

    const mapped: PrintableParticipantRow[] = [];
    for (const stu of students) {
      const profile = firstRelation(stu.profiles);
      if (profile && profile.is_active === false) continue;
      const cls = firstRelation(stu.classes);

      mapped.push({
        studentId: stu.id,
        nis: stu.nis || "-",
        nisn: stu.nisn || null,
        username: profile?.username || "-",
        fullName: profile?.full_name || "Siswa",
        classId: stu.class_id || null,
        className: cls?.name || "-",
        classCode: cls?.code || "-",
        sessionId: null,
        sessionName: null,
        roomName: null,
        seatNumber: null,
        attemptStatus: null,
      });
    }

    participants = sortPrintableParticipants(mapped);
  }

  const logoAsset = params.withLogoAsset
    ? await downloadSchoolLogoAsset(admin, schoolRow.logo_path)
    : null;

  const resolvedTz = resolveSafeTimeZone(
    params.requestedTimeZone,
    resolveSafeTimeZone(settingsRow?.timezone, "Asia/Makassar")
  );
  const cleanAppUrl = `${publicEnv.appUrl.replace(/\/+$/, "")}/login`;

  return {
    payload: {
      docType,
      scope: examInfo ? "exam" : "class",
      appLoginUrl: cleanAppUrl,
      generatedAt: new Date().toISOString(),
      timeZone: resolvedTz,
      roomLabel: params.roomLabel?.trim() || null,
      includeLiveStatus: Boolean(params.includeLiveStatus),
      school: {
        id: schoolRow.id,
        name: schoolRow.name,
        code: schoolRow.code,
        city: schoolRow.city || null,
        address: schoolRow.address || null,
        npsn: schoolRow.npsn || null,
        timezone: resolvedTz,
        logoUrl: getSchoolLogoPublicUrl(schoolRow.logo_path),
      },
      exam: examInfo,
      session: sessionInfo,
      targetClass,
      participants,
      availableClasses,
    },
    logoAsset,
  };
}
