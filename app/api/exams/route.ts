import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import {
  canTeacherAccessSubject,
  getTeacherScope,
  resolveTargetSchoolId,
} from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import { normalizeDisplayedQuestionCount } from "@/lib/exams/question-selection";

export async function GET(request: NextRequest) {
  const auth = await requireRoleApi([
    "school_admin",
    "teacher",
    "supervisor",
    "student",
    "super_admin",
  ]);
  if (!auth.ok) return auth.response;

  const admin = createSupabaseAdminClient();
  const role = auth.ctx.profile.role;
  const schoolId = resolveTargetSchoolId(
    auth.ctx,
    request.nextUrl.searchParams.get("schoolId")
  );

  if (role === "student") {
    const { data: student } = await admin
      .from("students")
      .select("id")
      .eq("profile_id", auth.ctx.userId)
      .single();
    if (!student) return NextResponse.json({ exams: [], enrollments: [], attempts: [], publishedResults: [] });

    const [{ data: enrollments }, { data: attempts }, { data: results }] = await Promise.all([
      admin
        .from("exam_session_students")
        .select(
          "exam_id, session_id, status, retake_allowed, extra_attempts_granted, exam_sessions(id, name, session_number, starts_at, ends_at, status), exams(id, title, description, exam_date, starts_at, ends_at, duration_minutes, total_questions, max_attempts, retake_policy, status, face_verification_enabled, subjects(name, code))"
        )
        .eq("student_id", student.id)
        .eq("status", "enrolled"),
      admin
        .from("exam_attempts")
        .select(
          "id, exam_id, session_id, attempt_number, status, face_verification_status, started_at, deadline_at, submitted_at"
        )
        .eq("student_id", student.id)
        .order("attempt_number", { ascending: false }),
      admin
        .from("exam_results")
        .select(
          "exam_id, attempt_id, total_score, max_possible_score, percentage, is_passed, is_published, published_at, created_at"
        )
        .eq("student_id", student.id)
        .eq("is_published", true),
    ]);

    return NextResponse.json({
      enrollments: enrollments || [],
      attempts: attempts || [],
      publishedResults: results || [],
      mustChangePassword: Boolean(auth.ctx.profile.must_change_password),
    });
  }

  if (role !== "super_admin" && !schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  let query = admin
    .from("exams")
    .select(
      "*, subjects(name, code), classes(name), exam_sessions(id, name, session_number, starts_at, ends_at, status, max_participants)"
    )
    .order("exam_date", { ascending: false });

  if (schoolId) {
    query = query.eq("school_id", schoolId);
  }

  if (role === "supervisor") {
    const { data: assigned } = await admin
      .from("exam_supervisors")
      .select("exam_id")
      .eq("supervisor_id", auth.ctx.userId)
      .eq("status", "assigned");
    const ids = Array.from(new Set((assigned || []).map((a) => a.exam_id)));
    if (ids.length === 0) return NextResponse.json({ exams: [] });
    query = query.in("id", ids);
  }

  if (role === "teacher") {
    const scope = await getTeacherScope(admin, auth.ctx.userId);
    if (scope.subjectIds.length > 0) {
      query = query.or(
        `created_by.eq.${auth.ctx.userId},subject_id.in.(${scope.subjectIds.join(",")})`
      );
    } else {
      query = query.eq("created_by", auth.ctx.userId);
    }
  }

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ exams: data || [] });
}

const createExamSchema = z.object({
  school_id: z.string().uuid().optional().nullable(),
  title: z.string().min(3).max(200),
  subject_id: z.string().uuid(),
  class_id: z.string().uuid().optional().nullable(),
  academic_year_id: z.string().uuid().optional().nullable(),
  semester_id: z.string().uuid().optional().nullable(),
  parent_exam_id: z.string().uuid().optional().nullable(),
  is_makeup: z.boolean().default(false),
  description: z.string().max(1000).optional().nullable(),
  exam_date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  duration_minutes: z.number().int().min(1).max(600),
  passing_score: z.number().min(0).max(100).default(75),
  max_attempts: z.number().int().min(1).max(10).default(1),
  retake_policy: z.enum(["best_score", "latest_score", "approved_score"]).default("best_score"),
  shuffle_questions: z.boolean().default(true),
  shuffle_options: z.boolean().default(true),
  mcma_scoring_mode: z.enum(["exact_match", "partial_credit"]).default("partial_credit"),
  allow_negative_score: z.boolean().default(false),
  face_verification_enabled: z.boolean().default(false),
  show_result_immediately: z.boolean().default(false),
  anti_cheat_config: z
    .object({
      require_fullscreen: z.boolean().default(true),
      detect_tab_switch: z.boolean().default(true),
      block_copy_paste: z.boolean().default(true),
      detect_shortcuts: z.boolean().default(true),
      allow_multiple_sessions: z.boolean().default(false),
      warning_threshold: z.number().int().min(1).default(2),
      review_threshold: z.number().int().min(1).default(4),
      auto_pause_threshold: z.number().int().min(0).default(6),
      watermark_enabled: z.boolean().default(true),
    })
    .optional(),
  question_ids: z.array(z.string().uuid()).min(1),
  question_count: z.number().int().min(1).max(500).optional().nullable(),
  sessions: z
    .array(
      z.object({
        session_number: z.number().int().min(1),
        name: z.string().min(1),
        room_name: z.string().optional().nullable(),
        max_participants: z.number().int().min(1).max(1000).default(100),
        starts_at: z.string(),
        ends_at: z.string(),
      })
    )
    .min(1),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin", "teacher", "super_admin"]);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createExamSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Konfigurasi ujian tidak valid" },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const schoolId = resolveTargetSchoolId(auth.ctx, data.school_id);
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  if (new Date(data.ends_at) <= new Date(data.starts_at)) {
    return NextResponse.json(
      { error: "Waktu selesai ujian harus lebih besar dari waktu mulai." },
      { status: 400 }
    );
  }

  for (const sess of data.sessions) {
    if (new Date(sess.ends_at) <= new Date(sess.starts_at)) {
      return NextResponse.json(
        { error: `Waktu selesai ${sess.name} harus lebih besar dari waktu mulai.` },
        { status: 400 }
      );
    }
  }

  const uniqueQuestionIds = Array.from(new Set(data.question_ids));
  const countCheck = normalizeDisplayedQuestionCount(
    uniqueQuestionIds.length,
    data.question_count
  );
  if (!countCheck.valid) {
    return NextResponse.json({ error: countCheck.error }, { status: 400 });
  }

  // Verify subject & optional foreign keys belong to target school
  const [{ data: subject }, classCheck, ayCheck, semCheck, parentCheck, { data: qRows }] =
    await Promise.all([
      admin
        .from("subjects")
        .select("id")
        .eq("id", data.subject_id)
        .eq("school_id", schoolId)
        .maybeSingle(),
      data.class_id
        ? admin.from("classes").select("id").eq("id", data.class_id).eq("school_id", schoolId).maybeSingle()
        : Promise.resolve({ data: { id: "ok" } }),
      data.academic_year_id
        ? admin.from("academic_years").select("id").eq("id", data.academic_year_id).eq("school_id", schoolId).maybeSingle()
        : Promise.resolve({ data: { id: "ok" } }),
      data.semester_id
        ? admin.from("semesters").select("id").eq("id", data.semester_id).eq("school_id", schoolId).maybeSingle()
        : Promise.resolve({ data: { id: "ok" } }),
      data.parent_exam_id
        ? admin.from("exams").select("id").eq("id", data.parent_exam_id).eq("school_id", schoolId).maybeSingle()
        : Promise.resolve({ data: { id: "ok" } }),
      admin
        .from("questions")
        .select("id, default_weight")
        .eq("school_id", schoolId)
        .in("id", uniqueQuestionIds),
    ]);

  if (!subject) {
    return NextResponse.json({ error: "Mata pelajaran tidak ditemukan pada sekolah ini." }, { status: 404 });
  }
  if (!classCheck.data || !ayCheck.data || !semCheck.data || !parentCheck.data) {
    return NextResponse.json({ error: "Referensi kelas/semester/ujian induk lintas sekolah ditolak." }, { status: 403 });
  }

  const teacherAllowed = await canTeacherAccessSubject(admin, auth.ctx, schoolId, data.subject_id);
  if (!teacherAllowed) {
    return NextResponse.json(
      { error: "Anda tidak memiliki penugasan pada mata pelajaran ini." },
      { status: 403 }
    );
  }

  if (!qRows || qRows.length !== uniqueQuestionIds.length) {
    return NextResponse.json(
      { error: "Sebagian soal tidak ditemukan atau bukan milik sekolah Anda." },
      { status: 403 }
    );
  }

  const { data: exam, error: examErr } = await admin
    .from("exams")
    .insert({
      school_id: schoolId,
      subject_id: data.subject_id,
      class_id: data.class_id || null,
      academic_year_id: data.academic_year_id || null,
      semester_id: data.semester_id || null,
      parent_exam_id: data.parent_exam_id || null,
      is_makeup: data.is_makeup,
      title: data.title,
      description: data.description || null,
      exam_date: data.exam_date,
      starts_at: data.starts_at,
      ends_at: data.ends_at,
      duration_minutes: data.duration_minutes,
      total_questions: countCheck.displayedCount,
      passing_score: data.passing_score,
      max_attempts: data.max_attempts,
      retake_policy: data.retake_policy,
      shuffle_questions: data.shuffle_questions,
      shuffle_options: data.shuffle_options,
      mcma_scoring_mode: data.mcma_scoring_mode,
      allow_negative_score: data.allow_negative_score,
      face_verification_enabled: data.face_verification_enabled,
      anti_cheat_config: data.anti_cheat_config || undefined,
      show_result_immediately: data.show_result_immediately,
      status: "scheduled",
      created_by: auth.ctx.userId,
      updated_by: auth.ctx.userId,
    })
    .select("*")
    .single();

  if (examErr || !exam) {
    return NextResponse.json({ error: examErr?.message || "Gagal membuat ujian" }, { status: 400 });
  }

  const weightLookup = new Map((qRows || []).map((q) => [q.id, q.default_weight]));
  const { error: eqInsertErr } = await admin.from("exam_questions").insert(
    uniqueQuestionIds.map((qId, idx) => ({
      school_id: schoolId,
      exam_id: exam.id,
      question_id: qId,
      question_order: idx + 1,
      weight: weightLookup.get(qId) ?? 1,
      created_by: auth.ctx.userId,
    }))
  );

  if (eqInsertErr) {
    await admin.from("exams").delete().eq("id", exam.id);
    return NextResponse.json({ error: eqInsertErr.message }, { status: 400 });
  }

  const { data: createdSessions, error: sessErr } = await admin
    .from("exam_sessions")
    .insert(
      data.sessions.map((s) => ({
        school_id: schoolId,
        exam_id: exam.id,
        session_number: s.session_number,
        name: s.name,
        room_name: s.room_name || null,
        max_participants: s.max_participants,
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        status: "scheduled",
        created_by: auth.ctx.userId,
      }))
    )
    .select("*");

  if (sessErr) {
    await admin.from("exams").delete().eq("id", exam.id);
    return NextResponse.json({ error: sessErr.message }, { status: 400 });
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "EXAM_CREATED",
    entityType: "exams",
    entityId: exam.id,
    metadata: {
      title: exam.title,
      total_questions: countCheck.displayedCount,
      pool_questions: uniqueQuestionIds.length,
      session_count: data.sessions.length,
      face_verification_enabled: data.face_verification_enabled,
      is_makeup: data.is_makeup,
    },
  });

  return NextResponse.json({ exam, sessions: createdSessions || [] }, { status: 201 });
}
