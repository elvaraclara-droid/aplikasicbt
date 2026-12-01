import React from "react";
import { ExamPrintCenter } from "@/components/documents/exam-print-center";
import type { PrintableDocumentType } from "@/lib/documents/exam-documents";

export default async function TeacherDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ doc?: string; examId?: string; classId?: string }>;
}) {
  const sp = await searchParams;
  const initialDocType: PrintableDocumentType =
    sp.doc === "attendance" ? "attendance" : "cards";

  return (
    <ExamPrintCenter
      title="Cetak Kartu Ujian & Daftar Hadir"
      description="Cetak kartu peserta ujian atau daftar hadir siswa untuk ujian mata pelajaran yang Anda kelola."
      allowClassScope={false}
      initialDocType={initialDocType}
      initialExamId={sp.examId || ""}
      initialClassId={sp.classId || ""}
    />
  );
}
