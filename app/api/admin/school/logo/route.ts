import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireRoleApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import {
  getSchoolLogoPublicUrl,
  MAX_SCHOOL_LOGO_BYTES,
  SCHOOL_LOGO_BUCKET,
  validateSchoolLogoBytes,
} from "@/lib/schools/logo";

/**
 * Uploads or replaces the authenticated school's logo (PNG/JPEG, max 2 MB) inside `school-assets`.
 */
export async function POST(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId) {
    return NextResponse.json(
      { error: "Akun Admin tidak terikat ke sekolah." },
      { status: 400 }
    );
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "File logo wajib diunggah." },
      { status: 400 }
    );
  }

  if (file.size <= 0 || file.size > MAX_SCHOOL_LOGO_BYTES) {
    return NextResponse.json(
      { error: "Ukuran logo harus antara 1 byte hingga 2 MB." },
      { status: 400 }
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const validated = validateSchoolLogoBytes(buffer);
  if (!validated) {
    return NextResponse.json(
      { error: "Format file tidak valid. Gunakan file gambar PNG atau JPG/JPEG." },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existingSchool } = await admin
    .from("schools")
    .select("id, logo_path")
    .eq("id", schoolId)
    .maybeSingle();

  if (!existingSchool) {
    return NextResponse.json(
      { error: "Data sekolah tidak ditemukan." },
      { status: 404 }
    );
  }

  const storagePath = `${schoolId}/logo-${crypto.randomUUID()}.${validated.ext}`;
  const { error: uploadErr } = await admin.storage
    .from(SCHOOL_LOGO_BUCKET)
    .upload(storagePath, buffer, {
      contentType: validated.contentType,
      cacheControl: "31536000",
      upsert: false,
    });

  if (uploadErr) {
    return NextResponse.json(
      { error: uploadErr.message || "Gagal mengunggah logo ke penyimpanan." },
      { status: 500 }
    );
  }

  const { error: updateErr } = await admin
    .from("schools")
    .update({
      logo_path: storagePath,
      updated_by: auth.ctx.userId,
    })
    .eq("id", schoolId);

  if (updateErr) {
    await admin.storage.from(SCHOOL_LOGO_BUCKET).remove([storagePath]).catch(() => null);
    return NextResponse.json(
      { error: updateErr.message || "Gagal menyimpan path logo sekolah." },
      { status: 400 }
    );
  }

  if (existingSchool.logo_path && existingSchool.logo_path !== storagePath) {
    await admin.storage
      .from(SCHOOL_LOGO_BUCKET)
      .remove([existingSchool.logo_path])
      .catch(() => null);
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "SCHOOL_LOGO_UPDATED",
    entityType: "schools",
    entityId: schoolId,
    metadata: { content_type: validated.contentType, size_bytes: file.size },
  });

  return NextResponse.json(
    {
      logo_path: storagePath,
      logo_url: getSchoolLogoPublicUrl(storagePath),
    },
    { status: 201 }
  );
}

/**
 * Deletes the authenticated school's logo and clears `schools.logo_path`.
 */
export async function DELETE() {
  const auth = await requireRoleApi(["school_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId) {
    return NextResponse.json(
      { error: "Akun Admin tidak terikat ke sekolah." },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existingSchool } = await admin
    .from("schools")
    .select("id, logo_path")
    .eq("id", schoolId)
    .maybeSingle();

  if (!existingSchool) {
    return NextResponse.json(
      { error: "Data sekolah tidak ditemukan." },
      { status: 404 }
    );
  }

  const { error: updateErr } = await admin
    .from("schools")
    .update({
      logo_path: null,
      updated_by: auth.ctx.userId,
    })
    .eq("id", schoolId);

  if (updateErr) {
    return NextResponse.json(
      { error: updateErr.message || "Gagal menghapus logo sekolah." },
      { status: 400 }
    );
  }

  if (existingSchool.logo_path) {
    await admin.storage
      .from(SCHOOL_LOGO_BUCKET)
      .remove([existingSchool.logo_path])
      .catch(() => null);
  }

  await recordAuditLog({
    schoolId,
    actorId: auth.ctx.userId,
    actorRole: auth.ctx.profile.role,
    action: "SCHOOL_LOGO_REMOVED",
    entityType: "schools",
    entityId: schoolId,
  });

  return NextResponse.json({ ok: true });
}
