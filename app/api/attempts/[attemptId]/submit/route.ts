import { NextResponse, type NextRequest } from "next/server";
import {
  isAttemptSessionSuperseded,
  requireFastStudentExamSession,
} from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { submitStudentAttempt } from "@/services/exam-attempt.service";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const auth = await requireFastStudentExamSession(request);
  if (!auth.ok) return auth.response;

  const { attemptId } = await context.params;
  const body = await request.json().catch(() => ({}));

  const admin = createSupabaseAdminClient();
  const { data: attempt } = await admin
    .from("exam_attempts")
    .select("id, exam_id, active_session_token_id")
    .eq("id", attemptId)
    .maybeSingle();

  if (attempt) {
    const { data: exam } = await admin
      .from("exams")
      .select("anti_cheat_config")
      .eq("id", attempt.exam_id)
      .maybeSingle();
    const antiCheat = (exam?.anti_cheat_config || {}) as Record<string, unknown>;
    const reqSessionTokenId =
      auth.ctx.sessionTokenId || request.cookies.get("cbt_session_token_id")?.value || null;

    if (
      isAttemptSessionSuperseded({
        attemptActiveSessionTokenId: attempt.active_session_token_id,
        requestSessionTokenId: reqSessionTokenId,
        allowMultipleSessions: Boolean(antiCheat.allow_multiple_sessions),
      })
    ) {
      return NextResponse.json(
        { error: "Sesi ujian telah digantikan oleh login perangkat lain." },
        { status: 401 }
      );
    }
  }

  try {
    const result = await submitStudentAttempt({
      attemptId,
      studentProfileId: auth.ctx.userId,
      reason: body?.reason,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
