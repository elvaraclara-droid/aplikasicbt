import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import {
  canTeacherAccessSubject,
  isSameSchoolOrSuperAdmin,
} from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sanitizeRichHtml, stripHtmlToPlainText } from "@/lib/security/html-sanitizer";
import { recordAuditLog } from "@/lib/security/audit";
import { validateQuestionAnswerStructure } from "@/lib/questions/validation";

async function loadScopedQuestion(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  questionId: string,
  authCtx: Parameters<typeof canTeacherAccessSubject>[1]
) {
  const { data: question } = await admin
    .from("questions")
    .select(
      "*, question_options(*), question_statements(*), question_media(*)"
    )
    .eq("id", questionId)
    .maybeSingle();

  if (!question) {
    return { error: NextResponse.json({ error: "Soal tidak ditemukan" }, { status: 404 }) };
  }

  if (!isSameSchoolOrSuperAdmin(authCtx, question.school_id)) {
    return { error: NextResponse.json({ error: "Akses ditolak lintas sekolah" }, { status: 403 }) };
  }

  if (
    authCtx.profile.role === "teacher" &&
    question.created_by !== authCtx.userId &&
    !(await canTeacherAccessSubject(admin, authCtx, question.school_id, question.subject_id))
  ) {
    return {
      error: NextResponse.json(
        { error: "Anda tidak memiliki kewenangan pada soal mata pelajaran ini." },
        { status: 403 }
      ),
    };
  }

  return { question };
}

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const admin = createSupabaseAdminClient();
  const scoped = await loadScopedQuestion(admin, id, auth.ctx);
  if ("error" in scoped) return scoped.error;
  const original = scoped.question;

  const { data: clone, error } = await admin
    .from("questions")
    .insert({
      school_id: original.school_id,
      bank_id: original.bank_id,
      category_id: original.category_id,
      subject_id: original.subject_id,
      class_id: original.class_id,
      question_type: original.question_type,
      difficulty: original.difficulty,
      topic: original.topic,
      competency: original.competency,
      stem_html: `${original.stem_html} <p><em>(Salinan)</em></p>`,
      stem_plain: `${original.stem_plain || ""} (Salinan)`.trim(),
      has_math: original.has_math,
      default_weight: original.default_weight,
      mcma_scoring_mode: original.mcma_scoring_mode,
      allow_negative_score: original.allow_negative_score,
      explanation_html: original.explanation_html,
      essay_rubric: original.essay_rubric,
      status: "active",
      created_by: auth.ctx.userId,
      updated_by: auth.ctx.userId,
    })
    .select("*")
    .single();

  if (error || !clone) {
    return NextResponse.json({ error: error?.message || "Gagal duplikasi" }, { status: 400 });
  }

  interface CloneOptionRow {
    option_label: string;
    content_html: string;
    is_correct: boolean;
    sort_order: number;
  }
  interface CloneStatementRow {
    statement_html: string;
    is_true: boolean;
    weight: number;
    sort_order: number;
  }
  interface CloneMediaRow {
    media_type: string;
    bucket_name: string;
    storage_path: string;
    file_name: string;
    mime_type: string;
    file_size_bytes: number;
    caption: string | null;
    status: string;
  }

  await Promise.all([
    original.question_options?.length
      ? admin.from("question_options").insert(
          (original.question_options as CloneOptionRow[]).map((o) => ({
            school_id: original.school_id,
            question_id: clone.id,
            option_label: o.option_label,
            content_html: o.content_html,
            is_correct: o.is_correct,
            sort_order: o.sort_order,
            created_by: auth.ctx.userId,
          }))
        )
      : Promise.resolve(),
    original.question_statements?.length
      ? admin.from("question_statements").insert(
          (original.question_statements as CloneStatementRow[]).map((s) => ({
            school_id: original.school_id,
            question_id: clone.id,
            statement_html: s.statement_html,
            is_true: s.is_true,
            weight: s.weight,
            sort_order: s.sort_order,
            created_by: auth.ctx.userId,
          }))
        )
      : Promise.resolve(),
    original.question_media?.length
      ? admin.from("question_media").insert(
          (original.question_media as CloneMediaRow[])
            .filter((m) => m.status === "active")
            .map((m) => ({
              school_id: original.school_id,
              question_id: clone.id,
              media_type: m.media_type,
              bucket_name: m.bucket_name,
              storage_path: m.storage_path,
              file_name: m.file_name,
              mime_type: m.mime_type,
              file_size_bytes: m.file_size_bytes,
              caption: m.caption,
              created_by: auth.ctx.userId,
            }))
        )
      : Promise.resolve(),
  ]);

  return NextResponse.json({ question: clone }, { status: 201 });
}

const patchQuestionSchema = z.object({
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
  topic: z.string().max(160).nullable().optional(),
  competency: z.string().max(240).nullable().optional(),
  default_weight: z.number().positive().max(100).optional(),
  has_math: z.boolean().optional(),
  mcma_scoring_mode: z.enum(["exact_match", "partial_credit"]).optional(),
  allow_negative_score: z.boolean().optional(),
  stem_html: z.string().min(1).optional(),
  explanation_html: z.string().nullable().optional(),
  essay_rubric: z.string().nullable().optional(),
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

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = patchQuestionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Payload edit soal tidak valid" },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const scoped = await loadScopedQuestion(admin, id, auth.ctx);
  if ("error" in scoped) return scoped.error;
  const existing = scoped.question;
  const data = parsed.data;

  if (data.options || data.statements) {
    const structErr = validateQuestionAnswerStructure({
      questionType: existing.question_type,
      options: data.options,
      statements: data.statements,
    });
    if (structErr) {
      return NextResponse.json({ error: structErr }, { status: 400 });
    }
  }

  const sanitizedStem = data.stem_html ? sanitizeRichHtml(data.stem_html) : undefined;
  const { data: updated, error } = await admin
    .from("questions")
    .update({
      difficulty: data.difficulty,
      topic: data.topic,
      competency: data.competency,
      default_weight: data.default_weight,
      has_math: data.has_math,
      mcma_scoring_mode: data.mcma_scoring_mode,
      allow_negative_score: data.allow_negative_score,
      stem_html: sanitizedStem,
      stem_plain: sanitizedStem ? stripHtmlToPlainText(sanitizedStem) : undefined,
      explanation_html:
        data.explanation_html !== undefined
          ? data.explanation_html
            ? sanitizeRichHtml(data.explanation_html)
            : null
          : undefined,
      essay_rubric: data.essay_rubric,
      updated_by: auth.ctx.userId,
    })
    .eq("id", id)
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  if (data.options && ["single_choice", "mcma"].includes(existing.question_type)) {
    await admin.from("question_options").delete().eq("question_id", id);
    await admin.from("question_options").insert(
      data.options.map((opt, idx) => ({
        school_id: existing.school_id,
        question_id: id,
        option_label: opt.option_label.toUpperCase(),
        content_html: sanitizeRichHtml(opt.content_html),
        is_correct: opt.is_correct,
        sort_order: idx,
        created_by: auth.ctx.userId,
      }))
    );
  }

  if (data.statements && existing.question_type === "true_false") {
    await admin.from("question_statements").delete().eq("question_id", id);
    await admin.from("question_statements").insert(
      data.statements.map((stmt, idx) => ({
        school_id: existing.school_id,
        question_id: id,
        statement_html: sanitizeRichHtml(stmt.statement_html),
        is_true: stmt.is_true,
        weight: stmt.weight,
        sort_order: idx,
        created_by: auth.ctx.userId,
      }))
    );
  }

  await recordAuditLog({
    schoolId: existing.school_id,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "QUESTION_UPDATED",
    entityType: "questions",
    entityId: id,
  });

  return NextResponse.json({ question: updated });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const admin = createSupabaseAdminClient();
  const scoped = await loadScopedQuestion(admin, id, auth.ctx);
  if ("error" in scoped) return scoped.error;
  const existing = scoped.question;

  const { count } = await admin
    .from("exam_questions")
    .select("id", { head: true, count: "exact" })
    .eq("question_id", id)
    .eq("school_id", existing.school_id);

  if ((count || 0) > 0) {
    await admin
      .from("questions")
      .update({ status: "archived", updated_by: auth.ctx.userId })
      .eq("id", id)
      .eq("school_id", existing.school_id);
  } else {
    await admin
      .from("questions")
      .delete()
      .eq("id", id)
      .eq("school_id", existing.school_id);
  }

  await recordAuditLog({
    schoolId: existing.school_id,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "QUESTION_DELETED_OR_ARCHIVED",
    entityType: "questions",
    entityId: id,
  });

  return NextResponse.json({ ok: true });
}
