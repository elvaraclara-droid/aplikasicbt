import { NextResponse, type NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { canTeacherAccessExam } from "@/lib/auth/tenant-scope";
import { selectAuthoritativeResultPerStudent } from "@/lib/exam/retake-policy";
import { buildCsvDocument, sanitizeSpreadsheetValue } from "@/lib/security/csv";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { fetchAllPagedRows } from "@/lib/supabase/paginate";
import {
  downloadSchoolLogoAsset,
  fitInsideBox,
  loadSchoolBranding,
} from "@/lib/schools/logo";
import { reconcileExamAttemptsAndResults } from "@/services/exam-reconcile.service";
import type { RetakePolicy } from "@/types/database";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ examId: string }> }
) {
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { examId } = await context.params;
  if (!z.string().uuid().safeParse(examId).success) {
    return NextResponse.json({ error: "ID ujian tidak valid" }, { status: 400 });
  }

  const format = request.nextUrl.searchParams.get("format") || "csv";
  const admin = createSupabaseAdminClient();

  const { data: exam } = await admin
    .from("exams")
    .select("id, school_id, subject_id, created_by, title, exam_date, retake_policy, subjects(name)")
    .eq("id", examId)
    .single();

  if (!exam) return NextResponse.json({ error: "Ujian tidak ditemukan" }, { status: 404 });
  if (!(await canTeacherAccessExam(admin, auth.ctx, exam))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await reconcileExamAttemptsAndResults(examId);

  interface ExportResultRow {
    student_id: string;
    attempt_id: string;
    auto_score: number;
    manual_score: number;
    total_score: number;
    percentage: number;
    is_passed: boolean;
    is_published?: boolean;
    approved_at?: string | null;
    created_at?: string;
    exam_attempts?: {
      attempt_number?: number;
      status?: string;
    } | null;
    students?: {
      nis?: string;
      classes?: { name?: string } | null;
      profiles?: { full_name?: string } | null;
    } | null;
  }

  const rawResults = await fetchAllPagedRows<ExportResultRow>((from, to) =>
    admin
      .from("exam_results")
      .select("*, exam_attempts(attempt_number, status), students(nis, classes(name), profiles!students_profile_id_fkey(full_name))")
      .eq("exam_id", examId)
      .order("percentage", { ascending: false })
      .range(from, to) as unknown as PromiseLike<{
      data: ExportResultRow[] | null;
      error: { message: string } | null;
    }>
  );

  const authoritativeResults = selectAuthoritativeResultPerStudent(
    rawResults,
    (exam.retake_policy as RetakePolicy) || "best_score"
  );

  const rows = authoritativeResults.map((r, i: number) => {
    const passLabel = r.is_passed ? "LULUS" : "BELUM LULUS";
    const statusLabel =
      r.exam_attempts?.status === "TERMINATED" ? `${passLabel} (DIHENTIKAN)` : passLabel;
    return {
      no: i + 1,
      nis: r.students?.nis || "-",
      nama: r.students?.profiles?.full_name || "Siswa",
      kelas: r.students?.classes?.name || "-",
      auto_score: Number(r.auto_score || 0),
      manual_score: Number(r.manual_score || 0),
      total_score: Number(r.total_score || 0),
      percentage: Number(r.percentage || 0),
      status: statusLabel,
    };
  });

  await admin.from("report_exports").insert({
    school_id: exam.school_id,
    exam_id: examId,
    export_type:
      format === "xlsx"
        ? "exam_results_xlsx"
        : format === "pdf"
          ? "exam_results_pdf"
          : "exam_results_csv",
    file_name: `hasil-ujian-${examId}.${format}`,
    row_count: rows.length,
    status: "completed",
    created_by: auth.ctx.userId,
  });

  if (format === "xlsx") {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Hasil Ujian");
    ws.columns = [
      { header: "No", key: "no", width: 6 },
      { header: "NIS", key: "nis", width: 16 },
      { header: "Nama Siswa", key: "nama", width: 28 },
      { header: "Kelas", key: "kelas", width: 16 },
      { header: "Nilai Auto", key: "auto_score", width: 12 },
      { header: "Nilai Manual", key: "manual_score", width: 12 },
      { header: "Total Skor", key: "total_score", width: 12 },
      { header: "Persentase (%)", key: "percentage", width: 14 },
      { header: "Keterangan", key: "status", width: 14 },
    ];
    rows.forEach((r) =>
      ws.addRow({
        ...r,
        nis: sanitizeSpreadsheetValue(r.nis),
        nama: sanitizeSpreadsheetValue(r.nama),
        kelas: sanitizeSpreadsheetValue(r.kelas),
        status: sanitizeSpreadsheetValue(r.status),
      })
    );
    const buf = await wb.xlsx.writeBuffer();
    return new NextResponse(Buffer.from(buf), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="hasil-ujian-${examId}.xlsx"`,
      },
    });
  }

  if (format === "pdf") {
    const branding = await loadSchoolBranding(admin, exam.school_id);
    const logoAsset = await downloadSchoolLogoAsset(admin, branding?.logoPath);

    const doc = new jsPDF({ orientation: "landscape" });
    let textX = 14;
    if (logoAsset) {
      const box = fitInsideBox(logoAsset.dimensions, 18, 18);
      doc.addImage(
        logoAsset.buffer.toString("base64"),
        logoAsset.type === "png" ? "PNG" : "JPEG",
        14,
        9,
        box.width,
        box.height
      );
      textX = 14 + box.width + 4;
    }

    if (branding?.name) {
      doc.setFontSize(12);
      doc.text(branding.name.toUpperCase(), textX, 14);
      doc.setFontSize(13);
      doc.text("LAPORAN HASIL UJIAN — CBT SMART EXAM", textX, 20);
      doc.setFontSize(9.5);
      doc.text(
        `Ujian: ${exam.title} | Tanggal: ${exam.exam_date} | Jumlah Peserta: ${rows.length}`,
        textX,
        26
      );
      doc.setDrawColor(30, 58, 138);
      doc.line(14, 30, 283, 30);
    } else {
      doc.setFontSize(14);
      doc.text(`LAPORAN HASIL UJIAN — CBT SMART EXAM`, textX, 16);
      doc.setFontSize(10);
      doc.text(
        `Ujian: ${exam.title} | Tanggal: ${exam.exam_date} | Jumlah Peserta: ${rows.length}`,
        textX,
        23
      );
    }

    autoTable(doc, {
      startY: branding?.name ? 34 : 28,
      head: [["No", "NIS", "Nama Siswa", "Kelas", "Auto", "Manual", "Total", "Nilai (%)", "Status"]],
      body: rows.map((r) => [
        r.no,
        r.nis,
        r.nama,
        r.kelas,
        r.auto_score,
        r.manual_score,
        r.total_score,
        `${r.percentage}%`,
        r.status,
      ]),
    });

    const pdfBytes = doc.output("arraybuffer");
    return new NextResponse(Buffer.from(pdfBytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="hasil-ujian-${examId}.pdf"`,
      },
    });
  }

  const csvContent = buildCsvDocument(
    ["no", "nis", "nama", "kelas", "auto_score", "manual_score", "total_score", "percentage", "status"],
    rows.map((r) => [
      r.no,
      r.nis,
      r.nama,
      r.kelas,
      r.auto_score,
      r.manual_score,
      r.total_score,
      r.percentage,
      r.status,
    ])
  );
  return new NextResponse(csvContent, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="hasil-ujian-${examId}.csv"`,
    },
  });
}
