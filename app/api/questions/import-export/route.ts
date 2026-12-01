import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi, type AuthenticatedContext } from "@/lib/auth/session";
import {
  canTeacherAccessSubject,
  getTeacherScope,
  resolveTargetSchoolId,
} from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  sanitizeRichHtml,
  stripHtmlToPlainText,
} from "@/lib/security/html-sanitizer";
import { recordAuditLog } from "@/lib/security/audit";
import {
  buildQuestionTemplateDocxBuffer,
  type SchoolDocxHeader,
} from "@/lib/questions/docx-template";
import { parseQuestionsFromDocxBuffer } from "@/lib/questions/docx-parser";
import { validateQuestionAnswerStructure } from "@/lib/questions/validation";
import {
  downloadSchoolLogoAsset,
  loadSchoolBranding,
} from "@/lib/schools/logo";
import type {
  DifficultyLevel,
  McmaScoringMode,
  QuestionType,
} from "@/types/database";

const MAX_DOCX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface ImportableQuestionItem {
  question_type: QuestionType;
  difficulty: DifficultyLevel;
  topic?: string | null;
  competency?: string | null;
  stem_html: string;
  has_math: boolean;
  default_weight: number;
  mcma_scoring_mode?: McmaScoringMode;
  explanation_html?: string | null;
  essay_rubric?: string | null;
  options?: Array<{
    option_label: string;
    content_html: string;
    is_correct: boolean;
  }>;
  statements?: Array<{
    statement_html: string;
    is_true: boolean;
    weight: number;
  }>;
}

const jsonImportSchema = z.object({
  school_id: z.string().uuid().optional().nullable(),
  bank_id: z.string().uuid(),
  subject_id: z.string().uuid(),
  questions: z.array(
    z.object({
      question_type: z.enum(["single_choice", "mcma", "true_false", "essay"]),
      difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
      topic: z.string().optional().nullable(),
      competency: z.string().optional().nullable(),
      stem_html: z.string().min(1),
      has_math: z.boolean().default(false),
      default_weight: z.number().positive().max(100).default(1),
      mcma_scoring_mode: z
        .enum(["exact_match", "partial_credit"])
        .default("partial_credit"),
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
    })
  ),
});

async function verifyImportScope(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  ctx: AuthenticatedContext;
  schoolId: string;
  bankId: string;
  subjectId: string;
}): Promise<NextResponse | null> {
  const { admin, ctx, schoolId, bankId, subjectId } = params;

  const [{ data: bank }, { data: subj }] = await Promise.all([
    admin
      .from("question_banks")
      .select("id")
      .eq("id", bankId)
      .eq("school_id", schoolId)
      .maybeSingle(),
    admin
      .from("subjects")
      .select("id")
      .eq("id", subjectId)
      .eq("school_id", schoolId)
      .maybeSingle(),
  ]);

  if (!bank || !subj) {
    return NextResponse.json(
      { error: "Bank soal atau mata pelajaran tidak ditemukan pada sekolah ini." },
      { status: 404 }
    );
  }

  if (!(await canTeacherAccessSubject(admin, ctx, schoolId, subjectId))) {
    return NextResponse.json(
      { error: "Guru tidak memiliki kewenangan pada mata pelajaran ini." },
      { status: 403 }
    );
  }

  return null;
}

async function insertImportedQuestions(params: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  schoolId: string;
  bankId: string;
  subjectId: string;
  userId: string;
  items: ImportableQuestionItem[];
}): Promise<{ importedCount: number; skippedErrors: string[] }> {
  const { admin, schoolId, bankId, subjectId, userId, items } = params;
  const limited = items.slice(0, 200);
  const skippedErrors: string[] = [];

  const validItems: ImportableQuestionItem[] = [];
  limited.forEach((item, idx) => {
    const structErr = validateQuestionAnswerStructure({
      questionType: item.question_type,
      options: item.options,
      statements: item.statements,
    });
    if (structErr) {
      skippedErrors.push(`Soal #${idx + 1}: ${structErr}`);
      return;
    }
    validItems.push(item);
  });

  if (validItems.length === 0) {
    return { importedCount: 0, skippedErrors };
  }

  // Batch insert questions in chunks of 50 to eliminate 200+ sequential roundtrips
  let importedCount = 0;
  for (let start = 0; start < validItems.length; start += 50) {
    const chunk = validItems.slice(start, start + 50);
    const { data: insertedQuestions, error: qErr } = await admin
      .from("questions")
      .insert(
        chunk.map((item) => {
          const stem = sanitizeRichHtml(item.stem_html);
          return {
            school_id: schoolId,
            bank_id: bankId,
            subject_id: subjectId,
            question_type: item.question_type,
            difficulty: item.difficulty,
            topic: item.topic || null,
            competency: item.competency || null,
            stem_html: stem,
            stem_plain: stripHtmlToPlainText(stem),
            has_math: item.has_math,
            default_weight: item.default_weight,
            mcma_scoring_mode: item.mcma_scoring_mode || "partial_credit",
            explanation_html: item.explanation_html
              ? sanitizeRichHtml(item.explanation_html)
              : null,
            essay_rubric: item.essay_rubric || null,
            status: "active",
            created_by: userId,
            updated_by: userId,
          };
        })
      )
      .select("id");

    if (qErr || !insertedQuestions) {
      skippedErrors.push(qErr?.message || "Gagal menyimpan batch soal.");
      continue;
    }

    const optionRows: Array<Record<string, unknown>> = [];
    const statementRows: Array<Record<string, unknown>> = [];

    insertedQuestions.forEach((qRow, idx) => {
      const source = chunk[idx];
      if (!source) return;
      if (source.options?.length && ["single_choice", "mcma"].includes(source.question_type)) {
        source.options.forEach((o, optIdx) => {
          optionRows.push({
            school_id: schoolId,
            question_id: qRow.id,
            option_label: o.option_label.toUpperCase(),
            content_html: sanitizeRichHtml(o.content_html),
            is_correct: o.is_correct,
            sort_order: optIdx,
            created_by: userId,
          });
        });
      }
      if (source.statements?.length && source.question_type === "true_false") {
        source.statements.forEach((s, stmtIdx) => {
          statementRows.push({
            school_id: schoolId,
            question_id: qRow.id,
            statement_html: sanitizeRichHtml(s.statement_html),
            is_true: s.is_true,
            weight: s.weight,
            sort_order: stmtIdx,
            created_by: userId,
          });
        });
      }
    });

    await Promise.all([
      optionRows.length > 0
        ? admin.from("question_options").insert(optionRows)
        : Promise.resolve(),
      statementRows.length > 0
        ? admin.from("question_statements").insert(statementRows)
        : Promise.resolve(),
    ]);

    importedCount += insertedQuestions.length;
  }

  return { importedCount, skippedErrors };
}

export async function GET(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const format = request.nextUrl.searchParams.get("format");
  const admin = createSupabaseAdminClient();

  if (format === "docx-template") {
    let schoolHeader: SchoolDocxHeader | undefined;
    if (auth.ctx.profile.school_id) {
      const branding = await loadSchoolBranding(admin, auth.ctx.profile.school_id);
      if (branding) {
        const logoAsset = await downloadSchoolLogoAsset(admin, branding.logoPath);
        schoolHeader = {
          name: branding.name,
          code: branding.code,
          city: branding.city,
          logoBuffer: logoAsset?.buffer,
          logoType: logoAsset?.type,
          logoDimensions: logoAsset?.dimensions ?? null,
        };
      }
    }
    const buffer = await buildQuestionTemplateDocxBuffer(schoolHeader);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition":
          'attachment; filename="template-bank-soal-cbt.docx"',
        "Cache-Control": "no-store",
      },
    });
  }

  const schoolId = resolveTargetSchoolId(
    auth.ctx,
    request.nextUrl.searchParams.get("schoolId")
  );
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const bankId = request.nextUrl.searchParams.get("bankId");

  let query = admin
    .from("questions")
    .select(
      "question_type, difficulty, topic, competency, stem_html, has_math, default_weight, mcma_scoring_mode, explanation_html, question_options(option_label, content_html, is_correct), question_statements(statement_html, is_true, weight)"
    )
    .eq("school_id", schoolId)
    .eq("status", "active");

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
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return new NextResponse(
    JSON.stringify(
      { exportedAt: new Date().toISOString(), questions: data || [] },
      null,
      2
    ),
    {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="bank-soal-export.json"',
      },
    }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const admin = createSupabaseAdminClient();
  const contentType = request.headers.get("content-type") || "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData().catch(() => null);
    const file = formData?.get("file");
    const bankIdRaw = formData?.get("bank_id");
    const subjectIdRaw = formData?.get("subject_id");
    const schoolIdRaw = formData?.get("school_id") as string | null;

    const schoolId = resolveTargetSchoolId(auth.ctx, schoolIdRaw);
    if (!schoolId) {
      return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
    }

    const idsSchema = z.object({
      bank_id: z.string().uuid(),
      subject_id: z.string().uuid(),
    });
    const idsParsed = idsSchema.safeParse({
      bank_id: bankIdRaw,
      subject_id: subjectIdRaw,
    });

    if (!idsParsed.success || !(file instanceof File)) {
      return NextResponse.json(
        { error: "File .docx, bank_id, dan subject_id wajib diisi" },
        { status: 400 }
      );
    }

    if (!file.name.toLowerCase().endsWith(".docx")) {
      return NextResponse.json(
        { error: "Hanya file Microsoft Word (.docx) yang didukung." },
        { status: 400 }
      );
    }

    if (file.size <= 0 || file.size > MAX_DOCX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Ukuran file .docx harus antara 1 byte hingga 10 MB." },
        { status: 400 }
      );
    }

    const scopeErr = await verifyImportScope({
      admin,
      ctx: auth.ctx,
      schoolId,
      bankId: idsParsed.data.bank_id,
      subjectId: idsParsed.data.subject_id,
    });
    if (scopeErr) return scopeErr;

    const buffer = Buffer.from(await file.arrayBuffer());
    const parsedDocx = await parseQuestionsFromDocxBuffer(buffer);

    if (parsedDocx.questions.length === 0) {
      return NextResponse.json(
        {
          error:
            parsedDocx.errors[0] ||
            "Tidak ada soal valid yang ditemukan pada file .docx.",
          errors: parsedDocx.errors,
          warnings: parsedDocx.warnings,
        },
        { status: 400 }
      );
    }

    const { importedCount, skippedErrors } = await insertImportedQuestions({
      admin,
      schoolId,
      bankId: idsParsed.data.bank_id,
      subjectId: idsParsed.data.subject_id,
      userId: auth.ctx.userId,
      items: parsedDocx.questions,
    });

    const combinedErrors = [...parsedDocx.errors, ...skippedErrors];

    await recordAuditLog({
      schoolId,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      action: "QUESTIONS_IMPORTED_DOCX",
      entityType: "question_banks",
      entityId: idsParsed.data.bank_id,
      metadata: {
        fileName: file.name,
        importedCount,
        skippedCount: combinedErrors.length,
      },
    });

    return NextResponse.json({
      ok: true,
      format: "docx",
      importedCount,
      skippedCount: combinedErrors.length,
      errors: combinedErrors,
      warnings: parsedDocx.warnings,
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = jsonImportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Format JSON import soal tidak valid" },
      { status: 400 }
    );
  }

  const schoolId = resolveTargetSchoolId(auth.ctx, parsed.data.school_id);
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const scopeErr = await verifyImportScope({
    admin,
    ctx: auth.ctx,
    schoolId,
    bankId: parsed.data.bank_id,
    subjectId: parsed.data.subject_id,
  });
  if (scopeErr) return scopeErr;

  const { importedCount, skippedErrors } = await insertImportedQuestions({
    admin,
    schoolId,
    bankId: parsed.data.bank_id,
    subjectId: parsed.data.subject_id,
    userId: auth.ctx.userId,
    items: parsed.data.questions,
  });

  if (importedCount === 0 && skippedErrors.length > 0) {
    return NextResponse.json(
      { error: skippedErrors[0], errors: skippedErrors },
      { status: 400 }
    );
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "QUESTIONS_IMPORTED_JSON",
    entityType: "question_banks",
    entityId: parsed.data.bank_id,
    metadata: { importedCount },
  });

  return NextResponse.json({
    ok: true,
    format: "json",
    importedCount,
    skippedCount: skippedErrors.length,
    errors: skippedErrors,
  });
}
