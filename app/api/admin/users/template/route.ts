import { NextResponse } from "next/server";
import { requireRoleApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { buildAccountImportTemplateBuffer } from "@/lib/users/excel-template";

/**
 * Generates an official `.xlsx` account import template for Siswa, Guru, and Pengawas
 * pre-populated with the authenticated school's active class and subject codes.
 */
export async function GET() {
  const auth = await requireRoleApi(["school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const [{ data: school }, { data: classes }, { data: subjects }] = await Promise.all([
    admin.from("schools").select("name").eq("id", schoolId).maybeSingle(),
    admin
      .from("classes")
      .select("code, name")
      .eq("school_id", schoolId)
      .order("grade_level")
      .order("name"),
    admin
      .from("subjects")
      .select("code, name")
      .eq("school_id", schoolId)
      .order("name"),
  ]);

  const buf = await buildAccountImportTemplateBuffer({
    schoolName: school?.name || null,
    classes: (classes || []) as Array<{ code: string; name: string }>,
    subjects: (subjects || []) as Array<{ code: string; name: string }>,
  });

  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="template-import-akun.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
