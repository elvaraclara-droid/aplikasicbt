import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireRoleApi } from "@/lib/auth/session";
import { purgeExpiredFaceSnapshots } from "@/services/face-retention.service";
import type { UserRole } from "@/types/database";

function isAuthorizedCronSecret(request: NextRequest): boolean {
  const configured = process.env.CRON_SECRET?.trim();
  if (!configured || configured.length < 16) return false;
  const authHeader = request.headers.get("authorization") || "";
  const expected = `Bearer ${configured}`;
  if (authHeader.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected));
}

async function handleCleanup(request: NextRequest) {
  let actorId: string | null = null;
  let actorRole: UserRole | null = null;

  if (!isAuthorizedCronSecret(request)) {
    const auth = await requireRoleApi(["super_admin"]);
    if (!auth.ok) return auth.response;
    actorId = auth.ctx.userId;
    actorRole = auth.ctx.profile.role;
  }

  try {
    const result = await purgeExpiredFaceSnapshots({ actorId, actorRole });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[FaceRetentionCron] Failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Gagal membersihkan data snapshot kadaluarsa" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return handleCleanup(request);
}

export async function GET(request: NextRequest) {
  if (!isAuthorizedCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return handleCleanup(request);
}
