"use client";

import { useParams } from "next/navigation";
import { ExamResultsView } from "@/components/results/exam-results-view";

export default function AdminExamResultsDetailPage() {
  const { examId } = useParams<{ examId: string }>();
  return (
    <ExamResultsView
      examId={examId}
      backHref="/admin/results"
      backLabel="Kembali ke Daftar Hasil Ujian"
    />
  );
}
