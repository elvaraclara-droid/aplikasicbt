"use client";

import { useParams } from "next/navigation";
import { ExamResultsView } from "@/components/results/exam-results-view";

export default function TeacherExamResultsPage() {
  const { examId } = useParams<{ examId: string }>();
  return (
    <ExamResultsView
      examId={examId}
      backHref="/teacher/exams"
      backLabel="Kembali ke Manajemen Ujian"
    />
  );
}
