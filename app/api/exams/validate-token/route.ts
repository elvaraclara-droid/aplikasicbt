import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/env";
import { hashExamToken, validateTokenFormat } from "@/lib/security/token";
import {
  checkRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from "@/lib/security/rate-limiter";

const validateSchema = z.object({
  examId: z.string().uuid(),
  sessionId: z.string().uuid(),
  token: z.string().min(6).max(24),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["student"]);
  if (!auth.ok) return auth.response;

  if (auth.ctx.profile.must_change_password) {
    return NextResponse.json(
      { error: "Silakan perbarui password sementara Anda terlebih dahulu." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = validateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Format token tidak valid" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: student } = await admin
    .from("students")
    .select("id, school_id, status")
    .eq("profile_id", auth.ctx.userId)
    .single();

  if (!student || student.status !== "active") {
    return NextResponse.json({ error: "Siswa tidak aktif" }, { status: 403 });
  }

  const rateKey = `validate_token:${student.id}`;
  const rate = await checkRateLimit(rateKey, 8, 10, 10);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: `Percobaan token melebihi batas. Tunggu ${rate.retryAfterSeconds} detik.` },
      { status: 429 }
    );
  }

  const fmt = validateTokenFormat(parsed.data.token);
  if (!fmt.valid) {
    await recordRateLimitFailure(rateKey, 8, 10, 10);
    return NextResponse.json({ error: fmt.error }, { status: 400 });
  }

  const env = getServerEnv();
  const tokenHash = hashExamToken(fmt.normalized, env.tokenHashPepper);

  const [{ data: enrollment }, { data: exam }, { data: session }, { data: tokenRow }] =
    await Promise.all([
      admin
        .from("exam_session_students")
        .select("id, status")
        .eq("exam_id", parsed.data.examId)
        .eq("session_id", parsed.data.sessionId)
        .eq("student_id", student.id)
        .maybeSingle(),
      admin
        .from("exams")
        .select("id, school_id, status")
        .eq("id", parsed.data.examId)
        .maybeSingle(),
      admin
        .from("exam_sessions")
        .select("id, status, starts_at, ends_at")
        .eq("id", parsed.data.sessionId)
        .eq("exam_id", parsed.data.examId)
        .maybeSingle(),
      admin
        .from("exam_tokens")
        .select("id, school_id, status, valid_from, valid_until, usage_policy, max_uses, use_count")
        .eq("exam_id", parsed.data.examId)
        .eq("session_id", parsed.data.sessionId)
        .eq("school_id", student.school_id)
        .eq("token_hash", tokenHash)
        .maybeSingle(),
    ]);

  if (!exam || exam.school_id !== student.school_id || !session || !enrollment || enrollment.status !== "enrolled") {
    return NextResponse.json(
      { error: "Anda tidak terdaftar pada ujian dan sesi ini." },
      { status: 403 }
    );
  }

  const now = new Date();
  if (!["scheduled", "active"].includes(exam.status) || !["scheduled", "active"].includes(session.status)) {
    return NextResponse.json(
      { error: "Ujian atau sesi belum aktif untuk menerima token." },
      { status: 403 }
    );
  }

  if (now < new Date(session.starts_at) || now > new Date(session.ends_at)) {
    return NextResponse.json(
      { error: "Di luar jadwal waktu sesi ujian yang ditentukan." },
      { status: 403 }
    );
  }

  if (
    !tokenRow ||
    tokenRow.status !== "active" ||
    now < new Date(tokenRow.valid_from) ||
    now > new Date(tokenRow.valid_until)
  ) {
    await recordRateLimitFailure(rateKey, 8, 10, 10);
    return NextResponse.json(
      { error: "Token tidak valid, belum aktif, atau telah dicabut." },
      { status: 403 }
    );
  }

  if (
    tokenRow.usage_policy === "limited_uses" &&
    tokenRow.max_uses !== null &&
    tokenRow.use_count >= tokenRow.max_uses
  ) {
    return NextResponse.json({ error: "Kuota penggunaan token habis." }, { status: 403 });
  }

  await clearRateLimit(rateKey);
  return NextResponse.json({ valid: true, tokenId: tokenRow.id });
}
