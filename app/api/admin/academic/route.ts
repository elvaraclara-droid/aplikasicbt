import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { resolveTargetSchoolId } from "@/lib/auth/tenant-scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import {
  deleteAcademicEntity,
  type AcademicQueryClient,
} from "@/lib/academic/deletion-guard";
import { getSchoolLogoPublicUrl } from "@/lib/schools/logo";
import {
  DEFAULT_KIOSK_EXIT_PIN,
  validateKioskPinFormat,
} from "@/lib/security/kiosk-pin";

export async function GET(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin", "teacher", "supervisor", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = resolveTargetSchoolId(
    auth.ctx,
    request.nextUrl.searchParams.get("schoolId")
  );

  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const canManageKioskPin = ["school_admin", "super_admin"].includes(auth.ctx.profile.role);
  const admin = createSupabaseAdminClient();
  const [
    { data: school },
    { data: settings },
    { data: academicYears },
    { data: semesters },
    { data: classes },
    { data: subjects },
    kioskRes,
  ] = await Promise.all([
    admin.from("schools").select("*").eq("id", schoolId).single(),
    admin.from("school_settings").select("*").eq("school_id", schoolId).maybeSingle(),
    admin.from("academic_years").select("*").eq("school_id", schoolId).order("start_date", { ascending: false }),
    admin.from("semesters").select("*").eq("school_id", schoolId).order("start_date", { ascending: false }),
    admin.from("classes").select("*").eq("school_id", schoolId).order("grade_level").order("name"),
    admin.from("subjects").select("*").eq("school_id", schoolId).order("name"),
    canManageKioskPin
      ? admin
          .from("school_kiosk_settings")
          .select("kiosk_exit_pin, updated_at")
          .eq("school_id", schoolId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  return NextResponse.json({
    school: school
      ? { ...school, logo_url: getSchoolLogoPublicUrl(school.logo_path) }
      : null,
    settings,
    kioskSettings: canManageKioskPin
      ? {
          kiosk_exit_pin: kioskRes.data?.kiosk_exit_pin || DEFAULT_KIOSK_EXIT_PIN,
          updated_at: kioskRes.data?.updated_at || null,
        }
      : null,
    academicYears: academicYears || [],
    semesters: semesters || [],
    classes: classes || [],
    subjects: subjects || [],
  });
}

const academicActionSchema = z.object({
  entity: z.enum([
    "academic_year",
    "semester",
    "class",
    "subject",
    "school_settings",
    "school_kiosk_settings",
    "school_profile",
  ]),
  schoolId: z.string().uuid().optional(),
  payload: z.record(z.unknown()),
});

const schoolSettingsSchema = z.object({
  default_face_verification: z.boolean().optional(),
  default_fullscreen_required: z.boolean().optional(),
  default_tab_switch_warning_threshold: z.coerce.number().int().min(1).max(50).optional(),
  default_tab_switch_review_threshold: z.coerce.number().int().min(1).max(100).optional(),
  default_auto_pause_threshold: z.coerce.number().int().min(0).max(100).optional(),
  allow_multiple_sessions: z.boolean().optional(),
  max_login_failures: z.coerce.number().int().min(3).max(20).optional(),
  lockout_duration_minutes: z.coerce.number().int().min(1).max(1440).optional(),
  face_data_retention_days: z.coerce.number().int().min(1).max(365).optional(),
  timezone: z.string().min(2).max(64).optional(),
  anti_cheat_defaults: z.record(z.unknown()).optional(),
});

export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = academicActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Input tidak valid" }, { status: 400 });
  }

  const schoolId = resolveTargetSchoolId(
    auth.ctx,
    parsed.data.schoolId || request.nextUrl.searchParams.get("schoolId")
  );
  if (!schoolId) {
    return NextResponse.json({ error: "Admin harus terikat ke sekolah" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { entity, payload } = parsed.data;

  if (entity === "academic_year") {
    const schema = z.object({
      name: z.string().trim().min(4).max(32),
      start_date: z.string().min(4),
      end_date: z.string().min(4),
      is_active: z.boolean().default(false),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json({ error: "Data tahun ajaran tidak valid" }, { status: 400 });
    }
    const v = vParsed.data;
    if (v.is_active) {
      await admin.from("academic_years").update({ is_active: false }).eq("school_id", schoolId);
    }
    const { data, error } = await admin
      .from("academic_years")
      .insert({ ...v, school_id: schoolId, created_by: auth.ctx.userId })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ item: data }, { status: 201 });
  }

  if (entity === "semester") {
    const schema = z.object({
      academic_year_id: z.string().uuid(),
      name: z.string().trim().min(2).max(32),
      semester_number: z.number().int().min(1).max(2),
      start_date: z.string().min(4),
      end_date: z.string().min(4),
      is_active: z.boolean().default(false),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json({ error: "Data semester tidak valid" }, { status: 400 });
    }
    const v = vParsed.data;

    const { data: ay } = await admin
      .from("academic_years")
      .select("id")
      .eq("id", v.academic_year_id)
      .eq("school_id", schoolId)
      .maybeSingle();
    if (!ay) {
      return NextResponse.json({ error: "Tahun ajaran bukan milik sekolah ini" }, { status: 403 });
    }

    if (v.is_active) {
      await admin.from("semesters").update({ is_active: false }).eq("school_id", schoolId);
    }
    const { data, error } = await admin
      .from("semesters")
      .insert({ ...v, school_id: schoolId, created_by: auth.ctx.userId })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ item: data }, { status: 201 });
  }

  if (entity === "class") {
    const schema = z.object({
      code: z.string().trim().min(2).max(32),
      name: z.string().trim().min(2).max(120),
      grade_level: z.string().trim().min(1).max(16),
      major: z.string().max(64).optional().nullable(),
      academic_year_id: z.string().uuid().optional().nullable(),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json({ error: "Data kelas tidak valid" }, { status: 400 });
    }
    const v = vParsed.data;

    if (v.academic_year_id) {
      const { data: ay } = await admin
        .from("academic_years")
        .select("id")
        .eq("id", v.academic_year_id)
        .eq("school_id", schoolId)
        .maybeSingle();
      if (!ay) {
        return NextResponse.json({ error: "Tahun ajaran bukan milik sekolah ini" }, { status: 403 });
      }
    }

    const { data, error } = await admin
      .from("classes")
      .insert({ ...v, code: v.code.toUpperCase(), school_id: schoolId, created_by: auth.ctx.userId })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ item: data }, { status: 201 });
  }

  if (entity === "subject") {
    const schema = z.object({
      code: z.string().trim().min(2).max(32),
      name: z.string().trim().min(2).max(120),
      grade_level: z.string().max(16).optional().nullable(),
      description: z.string().max(500).optional().nullable(),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json({ error: "Data mata pelajaran tidak valid" }, { status: 400 });
    }
    const v = vParsed.data;
    const { data, error } = await admin
      .from("subjects")
      .insert({ ...v, code: v.code.toUpperCase(), school_id: schoolId, created_by: auth.ctx.userId })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ item: data }, { status: 201 });
  }

  if (entity === "school_settings") {
    const vParsed = schoolSettingsSchema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json(
        { error: vParsed.error.issues[0]?.message || "Pengaturan sekolah tidak valid" },
        { status: 400 }
      );
    }

    const { data, error } = await admin
      .from("school_settings")
      .upsert(
        {
          ...vParsed.data,
          school_id: schoolId,
          updated_by: auth.ctx.userId,
        },
        { onConflict: "school_id" }
      )
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await recordAuditLog({
      schoolId,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      action: "SCHOOL_SETTINGS_UPDATED",
      entityType: "school_settings",
      entityId: schoolId,
    });
    return NextResponse.json({ item: data });
  }

  if (entity === "school_kiosk_settings") {
    const schema = z.object({
      kiosk_exit_pin: z.string().min(1).max(64),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json(
        { error: "PIN Pengawas Kiosk wajib diisi." },
        { status: 400 }
      );
    }

    const pinCheck = validateKioskPinFormat(vParsed.data.kiosk_exit_pin);
    if (!pinCheck.valid) {
      return NextResponse.json(
        { error: pinCheck.error || "Format PIN Pengawas Kiosk tidak valid." },
        { status: 400 }
      );
    }

    const { data, error } = await admin
      .from("school_kiosk_settings")
      .upsert(
        {
          school_id: schoolId,
          kiosk_exit_pin: pinCheck.normalized,
          updated_by: auth.ctx.userId,
        },
        { onConflict: "school_id" }
      )
      .select("school_id, kiosk_exit_pin, updated_at")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await recordAuditLog({
      schoolId,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      action: "SCHOOL_KIOSK_PIN_UPDATED",
      entityType: "school_kiosk_settings",
      entityId: schoolId,
    });
    return NextResponse.json({ item: data });
  }

  if (entity === "school_profile") {
    const schema = z.object({
      name: z.string().trim().min(3).max(160),
      npsn: z.string().max(20).optional().nullable(),
      education_level: z.string().max(32).optional(),
      address: z.string().max(500).optional().nullable(),
      city: z.string().max(120).optional().nullable(),
      province: z.string().max(120).optional().nullable(),
      phone: z.string().max(32).optional().nullable(),
      email: z.string().email().optional().nullable().or(z.literal("")),
    });
    const vParsed = schema.safeParse(payload);
    if (!vParsed.success) {
      return NextResponse.json({ error: "Profil sekolah tidak valid" }, { status: 400 });
    }
    const v = vParsed.data;
    const { data, error } = await admin
      .from("schools")
      .update({ ...v, email: v.email || null, updated_by: auth.ctx.userId })
      .eq("id", schoolId)
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ item: data });
  }

  return NextResponse.json({ error: "Entitas tidak didukung" }, { status: 400 });
}

const deleteAcademicSchema = z.object({
  entity: z.enum(["academic_year", "semester", "class", "subject"]),
  id: z.string().uuid("ID entitas tidak valid"),
});

/**
 * Deletes an academic year, semester, class, or subject for the authenticated school after dependency checks.
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId) {
    return NextResponse.json(
      { error: "Admin harus terikat ke sekolah" },
      { status: 400 }
    );
  }

  const jsonBody = await request.json().catch(() => null);
  const rawInput =
    jsonBody && typeof jsonBody === "object"
      ? jsonBody
      : {
          entity: request.nextUrl.searchParams.get("entity"),
          id: request.nextUrl.searchParams.get("id"),
        };

  const parsed = deleteAcademicSchema.safeParse(rawInput);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Parameter penghapusan tidak valid" },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const result = await deleteAcademicEntity(
    admin as unknown as AcademicQueryClient,
    {
      schoolId,
      entity: parsed.data.entity,
      id: parsed.data.id,
    }
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, usages: result.usages },
      { status: result.status }
    );
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: result.auditAction,
    entityType: result.entityType,
    entityId: result.deletedId,
    metadata: {
      code: result.deletedCode,
      name: result.deletedLabel,
      deletedSemestersCount: result.deletedSemestersCount,
    },
  });

  return NextResponse.json({
    ok: true,
    deleted: {
      entity: result.entity,
      id: result.deletedId,
      name: result.deletedLabel,
      code: result.deletedCode,
    },
  });
}
