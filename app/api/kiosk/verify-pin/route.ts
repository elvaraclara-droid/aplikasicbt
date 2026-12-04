import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedContext,
  requireFastStudentExamSession,
} from "@/lib/auth/session";
import { EXAM_AUTH_COOKIE_NAME } from "@/lib/auth/signed-token";
import { isSupabaseAdminConfigured } from "@/lib/env";
import { recordAuditLog } from "@/lib/security/audit";
import {
  DEFAULT_KIOSK_EXIT_PIN,
  verifyKioskPinMatch,
} from "@/lib/security/kiosk-pin";
import {
  checkRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from "@/lib/security/rate-limiter";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const verifyPinSchema = z.object({
  pin: z.string().trim().min(1).max(64),
  reason: z.enum(["exit", "unpin_unlock"]).default("exit"),
});

/**
 * Verifies the per-school Kiosk APK exit/unlock PIN for the currently logged-in user's school.
 */
export async function POST(request: NextRequest) {
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        code: "SERVICE_UNAVAILABLE",
        error: "Server verifikasi PIN belum terhubung.",
      },
      { status: 503 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = verifyPinSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        code: "BAD_REQUEST",
        error: "PIN Pengawas wajib diisi.",
      },
      { status: 400 }
    );
  }

  // Resolve session cleanly: fast HMAC check for active student exam cookie, or full Supabase session for any role
  let ctx = null;
  if (request.cookies.get(EXAM_AUTH_COOKIE_NAME)?.value) {
    const fast = await requireFastStudentExamSession(request);
    if (fast.ok) {
      ctx = fast.ctx;
    }
  }
  if (!ctx) {
    ctx = await getAuthenticatedContext();
  }

  if (!ctx) {
    return NextResponse.json(
      {
        ok: false,
        code: "UNAUTHENTICATED",
        error: "Sesi belum login atau telah berakhir.",
      },
      { status: 401 }
    );
  }

  const schoolId = ctx.profile.school_id;
  const rateKey = `kiosk_pin:${schoolId || "global"}:${ctx.userId}`;
  const rateDecision = await checkRateLimit(rateKey, 8, 10, 5);
  if (!rateDecision.allowed) {
    return NextResponse.json(
      {
        ok: false,
        code: "RATE_LIMITED",
        error: "Terlalu banyak percobaan PIN salah. Tunggu beberapa menit.",
        retryAfterSeconds: rateDecision.retryAfterSeconds,
      },
      { status: 429 }
    );
  }

  const admin = createSupabaseAdminClient();
  let expectedPin = DEFAULT_KIOSK_EXIT_PIN;

  if (schoolId) {
    const { data: kioskRow, error: kioskErr } = await admin
      .from("school_kiosk_settings")
      .select("kiosk_exit_pin")
      .eq("school_id", schoolId)
      .maybeSingle();

    if (kioskErr) {
      return NextResponse.json(
        {
          ok: false,
          code: "SERVICE_UNAVAILABLE",
          error: "Gagal membaca pengaturan PIN sekolah.",
        },
        { status: 503 }
      );
    }

    if (kioskRow?.kiosk_exit_pin) {
      expectedPin = kioskRow.kiosk_exit_pin;
    }
  }

  if (!verifyKioskPinMatch(parsed.data.pin, expectedPin)) {
    const failureDecision = await recordRateLimitFailure(rateKey, 8, 10, 5);
    if (!failureDecision.allowed) {
      return NextResponse.json(
        {
          ok: false,
          code: "RATE_LIMITED",
          error: "Terlalu banyak percobaan PIN salah. Tunggu beberapa menit.",
          retryAfterSeconds: failureDecision.retryAfterSeconds,
        },
        { status: 429 }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        code: "INVALID_PIN",
        error: "Password / PIN Pengawas sekolah salah.",
      },
      { status: 403 }
    );
  }

  await clearRateLimit(rateKey);
  await recordAuditLog({
    schoolId,
    actorId: ctx.userId,
    actorRole: ctx.profile.role,
    action: "KIOSK_PIN_VERIFIED",
    entityType: "school_kiosk_settings",
    entityId: schoolId || ctx.userId,
    metadata: { reason: parsed.data.reason },
    ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
    userAgent: request.headers.get("user-agent") || null,
  });

  return NextResponse.json({
    ok: true,
    valid: true,
    schoolId: schoolId || null,
  });
}
