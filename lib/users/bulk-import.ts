import "server-only";
import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireRoleApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import type { UserRole } from "@/types/database";
import {
  ACCOUNT_IMPORT_USERNAME_REGEX,
  type ImportableAccountRole,
  type ParsedAccountImportRow,
  parseAccountsFromCsv,
  parseAccountsFromXlsx,
  validateCustomImportPassword,
} from "@/lib/users/excel-template";

export interface ImportedAccountResultRow {
  role: ImportableAccountRole;
  username: string;
  full_name: string;
  nis?: string;
  nip?: string;
  temporaryPassword: string;
  passwordSource: "excel" | "auto";
  mustChangePassword: boolean;
}

export interface SkippedAccountResultRow {
  rowNumber: number;
  username: string;
  reason: string;
}

export interface BulkAccountImportSummary {
  createdCount: number;
  skippedCount: number;
  created: ImportedAccountResultRow[];
  skipped: SkippedAccountResultRow[];
}

const MAX_ROWS_PER_IMPORT = 500;

/**
 * Imports Siswa, Guru, and Pengawas accounts from an uploaded `.csv` or `.xlsx` file.
 * When a row supplies a custom `password`, `must_change_password` is `false` so the user
 * can log in immediately with that exact password; blank passwords generate secure CSPRNG ones.
 */
export async function importSchoolAccountsFromFile(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, "public", any>;
  schoolId: string;
  actorId: string;
  actorRole: UserRole;
  fileName: string;
  fileBuffer: ArrayBuffer;
}): Promise<BulkAccountImportSummary> {
  const lowerName = params.fileName.toLowerCase();
  let parsedRows: ParsedAccountImportRow[] = [];

  if (lowerName.endsWith(".csv")) {
    const text = new TextDecoder("utf-8").decode(params.fileBuffer);
    parsedRows = parseAccountsFromCsv(text);
  } else {
    parsedRows = await parseAccountsFromXlsx(params.fileBuffer);
  }

  if (parsedRows.length === 0) {
    throw new Error(
      "Tidak ada baris data akun yang valid (minimal butuh kolom: username, full_name, dan nis untuk siswa)."
    );
  }

  const [{ data: schoolClasses }, { data: schoolSubjects }] = await Promise.all([
    params.admin
      .from("classes")
      .select("id, code, name")
      .eq("school_id", params.schoolId),
    params.admin
      .from("subjects")
      .select("id, code, name")
      .eq("school_id", params.schoolId),
  ]);

  const classLookup = new Map<string, string>();
  for (const c of schoolClasses || []) {
    if (c.code) classLookup.set(String(c.code).trim().toUpperCase(), c.id);
    if (c.name) classLookup.set(String(c.name).trim().toUpperCase(), c.id);
  }

  const subjectLookup = new Map<string, string>();
  for (const s of schoolSubjects || []) {
    if (s.code) subjectLookup.set(String(s.code).trim().toUpperCase(), s.id);
    if (s.name) subjectLookup.set(String(s.name).trim().toUpperCase(), s.id);
  }

  const created: ImportedAccountResultRow[] = [];
  const skipped: SkippedAccountResultRow[] = [];

  for (const row of parsedRows.slice(0, MAX_ROWS_PER_IMPORT)) {
    const usernameLabel = row.username || `baris-${row.rowNumber}`;

    if (!row.role) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: usernameLabel,
        reason: `Role "${row.rawRole}" tidak dikenali (gunakan: siswa, guru, atau pengawas)`,
      });
      continue;
    }

    const username = row.username.trim().toLowerCase();
    if (!ACCOUNT_IMPORT_USERNAME_REGEX.test(username)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: usernameLabel,
        reason: "Username harus 3–64 karakter (huruf, angka, titik, strip, underscore)",
      });
      continue;
    }

    if (!row.full_name || row.full_name.trim().length < 2) {
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: "Nama lengkap wajib diisi (minimal 2 karakter)",
      });
      continue;
    }

    const pwdCheck = validateCustomImportPassword(row.password);
    if (!pwdCheck.valid) {
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: pwdCheck.error,
      });
      continue;
    }

    if (row.role === "student" && !row.nis) {
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: "NIS wajib diisi untuk akun Siswa",
      });
      continue;
    }

    const { data: existingProfile } = await params.admin
      .from("profiles")
      .select("id")
      .ilike("username", username)
      .maybeSingle();

    if (existingProfile) {
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: "Username sudah terdaftar",
      });
      continue;
    }

    if (row.role === "student" && row.nis) {
      const { data: existingNis } = await params.admin
        .from("students")
        .select("id")
        .eq("school_id", params.schoolId)
        .eq("nis", row.nis)
        .maybeSingle();

      if (existingNis) {
        skipped.push({
          rowNumber: row.rowNumber,
          username,
          reason: `NIS ${row.nis} sudah terdaftar`,
        });
        continue;
      }
    }

    const hasCustomPassword = Boolean(row.password);
    const assignedPassword =
      row.password || `Cbt#${crypto.randomBytes(5).toString("base64url")}`;
    const mustChangePassword = !hasCustomPassword;
    const authEmail =
      row.display_email ||
      `${username}.${crypto.randomBytes(3).toString("hex")}@auth.cbtsmartexam.internal`;

    const { data: authUser, error: authErr } = await params.admin.auth.admin.createUser({
      email: authEmail,
      password: assignedPassword,
      email_confirm: true,
      user_metadata: {
        role: row.role,
        school_id: params.schoolId,
        username,
      },
    });

    if (authErr || !authUser.user) {
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: authErr?.message || "Gagal membuat akun autentikasi",
      });
      continue;
    }

    const { error: profErr } = await params.admin.from("profiles").insert({
      id: authUser.user.id,
      school_id: params.schoolId,
      role: row.role,
      username,
      auth_email: authEmail,
      full_name: row.full_name.trim(),
      display_email: row.display_email || null,
      phone: row.phone || null,
      status: "active",
      is_active: true,
      must_change_password: mustChangePassword,
      created_by: params.actorId,
      updated_by: params.actorId,
    });

    if (profErr) {
      await params.admin.auth.admin.deleteUser(authUser.user.id);
      skipped.push({
        rowNumber: row.rowNumber,
        username,
        reason: profErr.message,
      });
      continue;
    }

    if (row.role === "student") {
      const classId = row.class_code
        ? classLookup.get(row.class_code.trim().toUpperCase()) ?? null
        : null;

      const { error: stuErr } = await params.admin.from("students").insert({
        school_id: params.schoolId,
        profile_id: authUser.user.id,
        class_id: classId,
        nis: row.nis!,
        nisn: row.nisn || null,
        gender: row.gender,
        created_by: params.actorId,
        updated_by: params.actorId,
      });

      if (stuErr) {
        await params.admin.auth.admin.deleteUser(authUser.user.id);
        skipped.push({
          rowNumber: row.rowNumber,
          username,
          reason: stuErr.message,
        });
        continue;
      }
    } else if (row.role === "teacher") {
      const { data: teacher, error: tErr } = await params.admin
        .from("teachers")
        .insert({
          school_id: params.schoolId,
          profile_id: authUser.user.id,
          nip: row.nip || null,
          created_by: params.actorId,
          updated_by: params.actorId,
        })
        .select("id")
        .single();

      if (tErr || !teacher) {
        await params.admin.auth.admin.deleteUser(authUser.user.id);
        skipped.push({
          rowNumber: row.rowNumber,
          username,
          reason: tErr?.message || "Gagal membuat profil guru",
        });
        continue;
      }

      const uniqueSubjectIds = [
        ...new Set(
          row.subject_codes
            .map((code) => subjectLookup.get(code.trim().toUpperCase()))
            .filter((id): id is string => Boolean(id))
        ),
      ];

      if (uniqueSubjectIds.length > 0) {
        await params.admin.from("teacher_subjects").insert(
          uniqueSubjectIds.map((subjectId) => ({
            school_id: params.schoolId,
            teacher_id: teacher.id,
            subject_id: subjectId,
            created_by: params.actorId,
          }))
        );
      }
    }

    created.push({
      role: row.role,
      username,
      full_name: row.full_name.trim(),
      nis: row.nis,
      nip: row.nip,
      temporaryPassword: assignedPassword,
      passwordSource: hasCustomPassword ? "excel" : "auto",
      mustChangePassword,
    });
  }

  await recordAuditLog({
    schoolId: params.schoolId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: "SCHOOL_ACCOUNTS_BULK_IMPORTED",
    entityType: "profiles",
    metadata: {
      created_count: created.length,
      skipped_count: skipped.length,
      custom_password_count: created.filter((c) => c.passwordSource === "excel").length,
      student_count: created.filter((c) => c.role === "student").length,
      teacher_count: created.filter((c) => c.role === "teacher").length,
      supervisor_count: created.filter((c) => c.role === "supervisor").length,
    },
  });

  return {
    createdCount: created.length,
    skippedCount: skipped.length,
    created,
    skipped,
  };
}

/**
 * Shared Next.js POST handler used by both `/api/admin/users/import` and `/api/admin/students/import`.
 */
export async function handleAccountImportRequest(request: NextRequest) {
  const auth = await requireRoleApi(["school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const schoolId = auth.ctx.profile.school_id;
  if (!schoolId) {
    return NextResponse.json({ error: "school_id diperlukan" }, { status: 400 });
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "File Excel (.xlsx) atau CSV wajib diunggah" },
      { status: 400 }
    );
  }

  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith(".csv") && !lowerName.endsWith(".xlsx")) {
    return NextResponse.json(
      { error: "Format file harus .xlsx atau .csv" },
      { status: 400 }
    );
  }

  try {
    const arrayBuf = await file.arrayBuffer();
    const admin = createSupabaseAdminClient();
    const summary = await importSchoolAccountsFromFile({
      admin,
      schoolId,
      actorId: auth.ctx.userId,
      actorRole: auth.ctx.profile.role,
      fileName: file.name,
      fileBuffer: arrayBuf,
    });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal memproses file import akun." },
      { status: 400 }
    );
  }
}
