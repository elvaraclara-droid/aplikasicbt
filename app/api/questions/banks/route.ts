import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import {
  canTeacherAccessSubject,
  getTeacherScope,
  resolveTargetSchoolId,
} from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = resolveTargetSchoolId(
    auth.ctx,
    request.nextUrl.searchParams.get("schoolId")
  );
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  let bankQuery = admin
    .from("question_banks")
    .select("*, subjects(name, code), classes(name)")
    .eq("school_id", schoolId)
    .order("created_at", { ascending: false });

  if (auth.ctx.profile.role === "teacher") {
    const scope = await getTeacherScope(admin, auth.ctx.userId);
    if (scope.subjectIds.length > 0 && scope.teacherId) {
      bankQuery = bankQuery.or(
        `teacher_id.eq.${scope.teacherId},created_by.eq.${auth.ctx.userId},subject_id.in.(${scope.subjectIds.join(",")})`
      );
    } else if (scope.teacherId) {
      bankQuery = bankQuery.or(
        `teacher_id.eq.${scope.teacherId},created_by.eq.${auth.ctx.userId}`
      );
    } else {
      bankQuery = bankQuery.eq("created_by", auth.ctx.userId);
    }
  }

  const [{ data: banks }, { data: categories }] = await Promise.all([
    bankQuery,
    admin
      .from("question_categories")
      .select("*")
      .eq("school_id", schoolId)
      .order("name"),
  ]);

  return NextResponse.json({
    banks: banks || [],
    categories: categories || [],
  });
}

const createSchema = z.object({
  school_id: z.string().uuid().optional().nullable(),
  type: z.enum(["bank", "category"]),
  subject_id: z.string().uuid().optional(),
  class_id: z.string().uuid().optional().nullable(),
  title: z.string().min(2).max(160).optional(),
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(500).optional().nullable(),
  grade_level: z.string().max(16).optional().nullable(),
  is_shared: z.boolean().default(false),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Input tidak valid" }, { status: 400 });
  }

  const schoolId = resolveTargetSchoolId(auth.ctx, parsed.data.school_id);
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  if (parsed.data.type === "category") {
    if (parsed.data.subject_id) {
      const { data: subj } = await admin
        .from("subjects")
        .select("id")
        .eq("id", parsed.data.subject_id)
        .eq("school_id", schoolId)
        .maybeSingle();
      if (!subj) {
        return NextResponse.json({ error: "Mata pelajaran tidak valid untuk sekolah ini." }, { status: 403 });
      }
      if (!(await canTeacherAccessSubject(admin, auth.ctx, schoolId, parsed.data.subject_id))) {
        return NextResponse.json(
          { error: "Anda tidak memiliki penugasan untuk mata pelajaran ini." },
          { status: 403 }
        );
      }
    }

    const { data, error } = await admin
      .from("question_categories")
      .insert({
        school_id: schoolId,
        subject_id: parsed.data.subject_id || null,
        name: parsed.data.name || parsed.data.title || "Kategori",
        description: parsed.data.description || null,
        created_by: auth.ctx.userId,
      })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ category: data }, { status: 201 });
  }

  if (!parsed.data.subject_id || !parsed.data.title) {
    return NextResponse.json(
      { error: "Mata pelajaran dan judul bank soal wajib diisi" },
      { status: 400 }
    );
  }

  const [{ data: subj }, classCheck] = await Promise.all([
    admin
      .from("subjects")
      .select("id")
      .eq("id", parsed.data.subject_id)
      .eq("school_id", schoolId)
      .maybeSingle(),
    parsed.data.class_id
      ? admin.from("classes").select("id").eq("id", parsed.data.class_id).eq("school_id", schoolId).maybeSingle()
      : Promise.resolve({ data: { id: "ok" } }),
  ]);

  if (!subj || !classCheck.data) {
    return NextResponse.json(
      { error: "Mata pelajaran atau kelas tidak valid untuk sekolah ini." },
      { status: 403 }
    );
  }

  if (!(await canTeacherAccessSubject(admin, auth.ctx, schoolId, parsed.data.subject_id))) {
    return NextResponse.json(
      { error: "Anda tidak memiliki penugasan untuk mata pelajaran ini." },
      { status: 403 }
    );
  }

  let teacherId: string | null = null;
  if (auth.ctx.profile.role === "teacher") {
    const scope = await getTeacherScope(admin, auth.ctx.userId);
    teacherId = scope.teacherId;
  }

  const { data: bank, error } = await admin
    .from("question_banks")
    .insert({
      school_id: schoolId,
      subject_id: parsed.data.subject_id,
      class_id: parsed.data.class_id || null,
      teacher_id: teacherId,
      title: parsed.data.title,
      description: parsed.data.description || null,
      grade_level: parsed.data.grade_level || null,
      is_shared: parsed.data.is_shared,
      created_by: auth.ctx.userId,
      updated_by: auth.ctx.userId,
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ bank }, { status: 201 });
}
