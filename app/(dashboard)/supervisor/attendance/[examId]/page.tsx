import React from "react";
import { ExamPrintCenter } from "@/components/documents/exam-print-center";

export default async function SupervisorAttendancePage({
  params,
}: {
  params: Promise<{ examId: string }>;
}) {
  const { examId } = await params;

  return (
    <ExamPrintCenter
      title="Cetak Daftar Hadir Peserta Ujian"
      description="Unduh PDF A4 atau cetak langsung daftar hadir resmi beserta kolom tanda tangan peserta dan Pengawas Ruang."
      allowClassScope={false}
      attendanceOnly
      initialDocType="attendance"
      initialExamId={examId}
      backHref={`/supervisor/monitoring/${examId}`}
      backLabel="Kembali ke Pemantauan Langsung"
    />
  );
}
