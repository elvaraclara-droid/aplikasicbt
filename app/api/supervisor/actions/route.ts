import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { executeSupervisorAction } from "@/services/supervisor.service";

const supervisorActionSchema = z.object({
  attemptId: z.string().uuid(),
  actionType: z.enum([
    "WARNING_SENT",
    "EXAM_PAUSED",
    "RESUME_APPROVED",
    "TIME_EXTENDED",
    "EXAM_TERMINATED",
    "MANUAL_FACE_APPROVED",
    "MANUAL_FACE_REJECTED",
  ]),
  reason: z.string().min(3, "Alasan wajib diisi minimal 3 karakter").max(500),
  extraMinutes: z.number().int().min(1).max(120).optional(),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["supervisor", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = supervisorActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Input tindakan tidak valid" },
      { status: 400 }
    );
  }

  try {
    const updated = await executeSupervisorAction({
      attemptId: parsed.data.attemptId,
      actionType: parsed.data.actionType,
      reason: parsed.data.reason,
      extraMinutes: parsed.data.extraMinutes,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      actorSchoolId: auth.ctx.profile.school_id,
    });

    return NextResponse.json({ ok: true, attempt: updated });
  } catch (err) {
    const msg = (err as Error).message || "Gagal memproses tindakan pengawas.";
    const status = /tidak memiliki akses|tidak ditugaskan|tidak memiliki izin/i.test(msg)
      ? 403
      : /tidak ditemukan/i.test(msg)
        ? 404
        : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
