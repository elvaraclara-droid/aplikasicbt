import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { canTeacherAccessExam } from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { applyManualGradeScore } from "@/services/grading.service";

const manualGradeSchema = z.object({
  manualGradingId: z.string().uuid(),
  awardedScore: z.number().min(0),
  graderNote: z.string().max(1000).default(""),
  reason: z.string().max(500).default("Penilaian manual guru"),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId && auth.ctx.profile.role !== "super_admin") {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const parsed = manualGradeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Data nilai tidak valid" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: mg } = await admin
    .from("manual_grading")
    .select("id, exam_id, exams(school_id, subject_id, created_by)")
    .eq("id", parsed.data.manualGradingId)
    .maybeSingle();

  if (!mg) {
    return NextResponse.json({ error: "Data penilaian manual tidak ditemukan" }, { status: 404 });
  }

  const joinedExam = Array.isArray(mg.exams) ? mg.exams[0] : mg.exams;
  if (!joinedExam || !(await canTeacherAccessExam(admin, auth.ctx, joinedExam))) {
    return NextResponse.json({ error: "Akses ditolak untuk ujian ini" }, { status: 403 });
  }

  try {
    await applyManualGradeScore({
      manualGradingId: parsed.data.manualGradingId,
      awardedScore: parsed.data.awardedScore,
      graderNote: parsed.data.graderNote,
      reason: parsed.data.reason,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      schoolId: schoolId || null,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
