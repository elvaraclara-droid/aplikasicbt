import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import {
  canTeacherAccessSubject,
  getTeacherScope,
  resolveTargetSchoolId,
} from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sanitizeRichHtml, stripHtmlToPlainText } from "@/lib/security/html-sanitizer";
import { recordAuditLog } from "@/lib/security/audit";
import { validateQuestionAnswerStructure } from "@/lib/questions/validation";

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

  const bankId = request.nextUrl.searchParams.get("bankId");
  const subjectId = request.nextUrl.searchParams.get("subjectId");
  const qType = request.nextUrl.searchParams.get("type");
  const difficulty = request.nextUrl.searchParams.get("difficulty");
  const q = request.nextUrl.searchParams.get("q")?.trim() || "";

  const admin = createSupabaseAdminClient();

  let query = admin
    .from("questions")
    .select(
      "*, question_options(*), question_statements(*), question_media(*), question_categories(name), subjects(name, code), question_banks(title)"
    )
    .eq("school_id", schoolId)
    .neq("status", "archived")
    .order("created_at", { ascending: false })
    .limit(500);

  if (auth.ctx.profile.role === "teacher") {
    const scope = await getTeacherScope(admin, auth.ctx.userId);
    if (scope.subjectIds.length > 0) {
      query = query.or(
        `created_by.eq.${auth.ctx.userId},subject_id.in.(${scope.subjectIds.join(",")})`
      );
    } else {
      query = query.eq("created_by", auth.ctx.userId);
    }
  }

  if (bankId) query = query.eq("bank_id", bankId);
  if (subjectId) query = query.eq("subject_id", subjectId);
  if (qType) query = query.eq("question_type", qType);
  if (difficulty) query = query.eq("difficulty", difficulty);

  // Filter on server before limit(500) so questions beyond row 500 still show up in search
  if (q) {
    const escaped = q.replace(/[%_\\]/g, "\\$&").replace(/[,()]/g, " ");
    query = query.or(
      `stem_plain.ilike.%${escaped}%,topic.ilike.%${escaped}%,competency.ilike.%${escaped}%`
    );
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ questions: data || [] });
}

const createQuestionSchema = z.object({
  school_id: z.string().uuid().optional().nullable(),
  bank_id: z.string().uuid(),
  category_id: z.string().uuid().optional().nullable(),
  subject_id: z.string().uuid(),
  class_id: z.string().uuid().optional().nullable(),
  question_type: z.enum(["single_choice", "mcma", "true_false", "essay"]),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  topic: z.string().max(160).optional().nullable(),
  competency: z.string().max(240).optional().nullable(),
  stem_html: z.string().min(1),
  has_math: z.boolean().default(false),
  default_weight: z.number().positive().max(100).default(1),
  mcma_scoring_mode: z.enum(["exact_match", "partial_credit"]).default("partial_credit"),
  allow_negative_score: z.boolean().default(false),
  explanation_html: z.string().optional().nullable(),
  essay_rubric: z.string().optional().nullable(),
  options: z
    .array(
      z.object({
        option_label: z.string().min(1).max(4),
        content_html: z.string().min(1),
        is_correct: z.boolean(),
      })
    )
    .optional(),
  statements: z
    .array(
      z.object({
        statement_html: z.string().min(1),
        is_true: z.boolean(),
        weight: z.number().positive().default(1),
      })
    )
    .optional(),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createQuestionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Data soal tidak valid" },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const schoolId = resolveTargetSchoolId(auth.ctx, data.school_id);
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  const [{ data: bank }, { data: subject }, categoryCheck, classCheck] = await Promise.all([
    admin
      .from("question_banks")
      .select("id, subject_id")
      .eq("id", data.bank_id)
      .eq("school_id", schoolId)
      .maybeSingle(),
    admin
      .from("subjects")
      .select("id")
      .eq("id", data.subject_id)
      .eq("school_id", schoolId)
      .maybeSingle(),
    data.category_id
      ? admin
          .from("question_categories")
          .select("id")
          .eq("id", data.category_id)
          .eq("school_id", schoolId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "ok" } }),
    data.class_id
      ? admin
          .from("classes")
          .select("id")
          .eq("id", data.class_id)
          .eq("school_id", schoolId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "ok" } }),
  ]);

  if (!bank || !subject || !categoryCheck.data || !classCheck.data) {
    return NextResponse.json(
      { error: "Bank soal, mata pelajaran, kategori, atau kelas lintas sekolah tidak valid." },
      { status: 403 }
    );
  }

  if (!(await canTeacherAccessSubject(admin, auth.ctx, schoolId, data.subject_id))) {
    return NextResponse.json(
      { error: "Guru tidak memiliki kewenangan pada mata pelajaran ini." },
      { status: 403 }
    );
  }

  const structError = validateQuestionAnswerStructure({
    questionType: data.question_type,
    options: data.options,
    statements: data.statements,
  });
  if (structError) {
    return NextResponse.json({ error: structError }, { status: 400 });
  }

  const sanitizedStem = sanitizeRichHtml(data.stem_html);
  const plainStem = stripHtmlToPlainText(sanitizedStem);

  const { data: question, error: qErr } = await admin
    .from("questions")
    .insert({
      school_id: schoolId,
      bank_id: data.bank_id,
      category_id: data.category_id || null,
      subject_id: data.subject_id,
      class_id: data.class_id || null,
      question_type: data.question_type,
      difficulty: data.difficulty,
      topic: data.topic || null,
      competency: data.competency || null,
      stem_html: sanitizedStem,
      stem_plain: plainStem,
      has_math: data.has_math,
      default_weight: data.default_weight,
      mcma_scoring_mode: data.mcma_scoring_mode,
      allow_negative_score: data.allow_negative_score,
      explanation_html: data.explanation_html ? sanitizeRichHtml(data.explanation_html) : null,
      essay_rubric: data.essay_rubric || null,
      status: "active",
      created_by: auth.ctx.userId,
      updated_by: auth.ctx.userId,
    })
    .select("*")
    .single();

  if (qErr || !question) {
    return NextResponse.json({ error: qErr?.message || "Gagal membuat soal" }, { status: 400 });
  }

  if (data.options?.length && ["single_choice", "mcma"].includes(data.question_type)) {
    const { error: optErr } = await admin.from("question_options").insert(
      data.options.map((opt, idx) => ({
        school_id: schoolId,
        question_id: question.id,
        option_label: opt.option_label.toUpperCase(),
        content_html: sanitizeRichHtml(opt.content_html),
        is_correct: opt.is_correct,
        sort_order: idx,
        created_by: auth.ctx.userId,
      }))
    );
    if (optErr) {
      await admin.from("questions").delete().eq("id", question.id);
      return NextResponse.json({ error: optErr.message }, { status: 400 });
    }
  }

  if (data.statements?.length && data.question_type === "true_false") {
    const { error: stmtErr } = await admin.from("question_statements").insert(
      data.statements.map((stmt, idx) => ({
        school_id: schoolId,
        question_id: question.id,
        statement_html: sanitizeRichHtml(stmt.statement_html),
        is_true: stmt.is_true,
        weight: stmt.weight,
        sort_order: idx,
        created_by: auth.ctx.userId,
      }))
    );
    if (stmtErr) {
      await admin.from("questions").delete().eq("id", question.id);
      return NextResponse.json({ error: stmtErr.message }, { status: 400 });
    }
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "QUESTION_CREATED",
    entityType: "questions",
    entityId: question.id,
    metadata: { question_type: data.question_type, bank_id: data.bank_id },
  });

  return NextResponse.json({ question }, { status: 201 });
}
