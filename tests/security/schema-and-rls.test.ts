import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const REQUIRED_TABLES = [
  "profiles",
  "schools",
  "school_settings",
  "school_kiosk_settings",
  "academic_years",
  "semesters",
  "classes",
  "students",
  "teachers",
  "subjects",
  "teacher_subjects",
  "question_banks",
  "questions",
  "question_options",
  "question_statements",
  "question_media",
  "question_categories",
  "exams",
  "exam_questions",
  "exam_sessions",
  "exam_session_students",
  "exam_supervisors",
  "exam_tokens",
  "exam_attempts",
  "student_answers",
  "answer_details",
  "exam_activity_logs",
  "exam_security_events",
  "supervisor_actions",
  "supervisor_override_logs",
  "exam_announcements",
  "user_sessions",
  "face_verification_records",
  "exam_results",
  "manual_grading",
  "grading_history",
  "report_exports",
  "audit_logs",
  "system_settings",
  "notifications",
];

describe("Supabase Migration Schema & RLS Completeness", () => {
  const migrationsDir = path.join(process.cwd(), "supabase", "migrations");
  const sqlFiles = fs.readdirSync(migrationsDir).sort();
  const combinedSql = sqlFiles
    .map((f) => fs.readFileSync(path.join(migrationsDir, f), "utf8"))
    .join("\n");

  it("creates every required table in migrations", () => {
    for (const table of REQUIRED_TABLES) {
      const pattern = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`, "i");
      expect(combinedSql, `Missing CREATE TABLE for ${table}`).toMatch(pattern);
    }
  });

  it("enables Row Level Security on every required table", () => {
    for (const table of REQUIRED_TABLES) {
      const rlsPattern = new RegExp(
        `ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`,
        "i"
      );
      expect(combinedSql, `Missing ENABLE ROW LEVEL SECURITY for ${table}`).toMatch(rlsPattern);
    }
  });

  it("does not grant student or supervisor SELECT policies on answer key tables", () => {
    const rlsSql = fs.readFileSync(
      path.join(migrationsDir, "0006_rls_helpers_and_policies.sql"),
      "utf8"
    );
    const optPolicyMatch = rlsSql.match(
      /CREATE POLICY question_options_staff_only[\s\S]*?;/i
    );
    const stmtPolicyMatch = rlsSql.match(
      /CREATE POLICY question_statements_staff_only[\s\S]*?;/i
    );
    expect(optPolicyMatch?.[0]).toBeTruthy();
    expect(optPolicyMatch?.[0]).not.toContain("'student'");
    expect(optPolicyMatch?.[0]).not.toContain("'supervisor'");
    expect(stmtPolicyMatch?.[0]).toBeTruthy();
    expect(stmtPolicyMatch?.[0]).not.toContain("'student'");
    expect(stmtPolicyMatch?.[0]).not.toContain("'supervisor'");
  });

  it("hardens RLS helpers in private schema without granting student or supervisor answer key access", () => {
    const hardeningSql = fs.readFileSync(
      path.join(migrationsDir, "0010_rls_private_helpers_and_initplan.sql"),
      "utf8"
    );
    const optAlterMatch = hardeningSql.match(
      /ALTER POLICY question_options_staff_only[\s\S]*?;/i
    );
    const stmtAlterMatch = hardeningSql.match(
      /ALTER POLICY question_statements_staff_only[\s\S]*?;/i
    );
    expect(optAlterMatch?.[0]).toBeTruthy();
    expect(optAlterMatch?.[0]).not.toContain("'student'");
    expect(optAlterMatch?.[0]).not.toContain("'supervisor'");
    expect(stmtAlterMatch?.[0]).toBeTruthy();
    expect(stmtAlterMatch?.[0]).not.toContain("'student'");
    expect(stmtAlterMatch?.[0]).not.toContain("'supervisor'");
    expect(hardeningSql).toContain("REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC, anon, authenticated;");
  });

  it("restricts save_student_answers_batch execution to service_role only", () => {
    const batchSql = fs.readFileSync(
      path.join(migrationsDir, "0011_batch_save_student_answers.sql"),
      "utf8"
    );
    expect(batchSql).toContain("SECURITY DEFINER");
    expect(batchSql).toContain("SET search_path = public");
    expect(batchSql).toContain(
      "REVOKE ALL ON FUNCTION public.save_student_answers_batch(\n  UUID, UUID, UUID, UUID, UUID, JSONB, UUID\n) FROM PUBLIC, anon, authenticated;"
    );
    expect(batchSql).toContain("TO service_role;");
  });

  it("isolates school_kiosk_settings from students, teachers, supervisors, and anon", () => {
    const kioskSql = fs.readFileSync(
      path.join(migrationsDir, "0015_school_kiosk_settings.sql"),
      "utf8"
    );
    expect(kioskSql).toContain("REVOKE ALL ON TABLE public.school_kiosk_settings FROM anon;");
    expect(kioskSql).toContain("private.is_super_admin()");
    expect(kioskSql).toContain("private.is_school_admin_of(school_id)");
    expect(kioskSql).not.toContain("current_school_id()");
  });
});
