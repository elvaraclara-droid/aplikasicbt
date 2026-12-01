import React from "react";
import { ExamPrintCenter } from "@/components/documents/exam-print-center";
import type { PrintableDocumentType } from "@/lib/documents/exam-documents";

export default async function AdminDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ doc?: string; examId?: string; classId?: string }>;
}) {
  const sp = await searchParams;
  const initialDocType: PrintableDocumentType =
    sp.doc === "attendance" ? "attendance" : "cards";

  return (
    <ExamPrintCenter
      title="Kartu Ujian & Format Absen Siswa"
      description="Cetak kartu peserta ujian CBT (6 kartu/lembar A4) dan daftar hadir resmi per ujian/sesi atau per kelas."
      allowClassScope
      initialDocType={initialDocType}
      initialExamId={sp.examId || ""}
      initialClassId={sp.classId || ""}
    />
  );
}
