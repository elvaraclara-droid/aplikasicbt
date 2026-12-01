import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import { canTeacherAccessExam } from "@/lib/auth/tenant-scope";
import { selectAuthoritativeResultPerStudent } from "@/lib/exam/retake-policy";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { fetchAllPagedRows } from "@/lib/supabase/paginate";
import { reconcileExamAttemptsAndResults } from "@/services/exam-reconcile.service";
import type { RetakePolicy } from "@/types/database";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ examId: string }> }
) {
  // NOTE: Supervisor is intentionally excluded from modifying/viewing grading sheets if unauthorized,
  // only teachers, school_admin, and super_admin manage results & item analysis.
  const auth = await requireRoleApi(["teacher", "school_admin", "super_admin"]);
  if (!auth.ok) return auth.response;

  const { examId } = await context.params;
  if (!z.string().uuid().safeParse(examId).success) {
    return NextResponse.json({ error: "ID ujian tidak valid" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  const { data: exam } = await admin
    .from("exams")
    .select("*, subjects(name, code)")
    .eq("id", examId)
    .single();

  if (!exam) return NextResponse.json({ error: "Ujian tidak ditemukan" }, { status: 404 });
  if (!(await canTeacherAccessExam(admin, auth.ctx, exam))) {
    return NextResponse.json({ error: "Akses ditolak" }, { status: 403 });
  }

  await reconcileExamAttemptsAndResults(examId);

  interface RawResultRow {
    id: string;
    student_id: string;
    attempt_id: string;
    auto_score: number;
    manual_score: number;
    total_score: number;
    max_possible_score: number;
    percentage: number;
    is_passed: boolean;
    grading_status: string;
    is_published: boolean;
    approved_at: string | null;
    created_at: string;
    exam_attempts?:
      | { attempt_number?: number; status?: string; termination_reason?: string | null }
      | Array<{ attempt_number?: number; status?: string; termination_reason?: string | null }>
      | null;
    students?: unknown;
  }

  const [rawResults, manualQueue, rpcItemAnalysis, { data: examQuestions }] =
    await Promise.all([
      fetchAllPagedRows<RawResultRow>((from, to) =>
        admin
          .from("exam_results")
          .select("*, exam_attempts(attempt_number, status, termination_reason), students(nis, nisn, class_id, classes(name), profiles!students_profile_id_fkey(full_name, username))")
          .eq("exam_id", examId)
          .order("percentage", { ascending: false })
          .range(from, to) as unknown as PromiseLike<{
          data: RawResultRow[] | null;
          error: { message: string } | null;
        }>
      ),
      fetchAllPagedRows<Record<string, unknown>>((from, to) =>
        admin
          .from("manual_grading")
          .select("*, questions(stem_plain, essay_rubric), students(nis, profiles!students_profile_id_fkey(full_name))")
          .eq("exam_id", examId)
          .order("status")
          .order("id")
          .range(from, to) as unknown as PromiseLike<{
          data: Array<Record<string, unknown>> | null;
          error: { message: string } | null;
        }>
      ),
      admin.rpc("get_exam_item_analysis", { p_exam_id: examId }),
      admin
        .from("exam_questions")
        .select("question_id, question_order, weight, questions(stem_plain, question_type, difficulty)")
        .eq("exam_id", examId)
        .order("question_order"),
    ]);

  // Attach student essay text to manual queue items in safe chunks
  const manualList = manualQueue;
  if (manualList.length > 0) {
    const attemptIds = Array.from(
      new Set(manualList.map((m) => String(m.attempt_id || "")).filter(Boolean))
    );
    const ansLookup = new Map<string, string | null>();
    for (let i = 0; i < attemptIds.length; i += 100) {
      const chunk = attemptIds.slice(i, i + 100);
      const { data: essayAnswers } = await admin
        .from("student_answers")
        .select("attempt_id, question_id, essay_answer")
        .in("attempt_id", chunk);
      for (const a of essayAnswers || []) {
        ansLookup.set(`${a.attempt_id}:${a.question_id}`, a.essay_answer);
      }
    }
    for (const item of manualList) {
      item.essay_answer = ansLookup.get(`${item.attempt_id}:${item.question_id}`) || "";
    }
  }

  const rows = selectAuthoritativeResultPerStudent(
    rawResults,
    (exam.retake_policy as RetakePolicy) || "best_score"
  );
  const percentages = rows.map((r) => Number(r.percentage || 0));
  const stats = {
    participantCount: rows.length,
    passedCount: rows.filter((r) => r.is_passed).length,
    averagePercentage:
      percentages.length > 0
        ? Math.round((percentages.reduce((a, b) => a + b, 0) / percentages.length) * 100) / 100
        : 0,
    highestPercentage: percentages.length > 0 ? Math.max(...percentages) : 0,
    lowestPercentage: percentages.length > 0 ? Math.min(...percentages) : 0,
  };

  interface ExamQuestionAnalysisRow {
    question_id: string;
    question_order: number;
    weight: number;
    questions?: { question_type?: string; difficulty?: string; stem_plain?: string } | null;
  }

  const rpcStatsByQuestion = new Map<
    string,
    { total_responses: number; correct_count: number; average_score: number }
  >();

  if (!rpcItemAnalysis.error && Array.isArray(rpcItemAnalysis.data)) {
    for (const row of rpcItemAnalysis.data as Array<{
      question_id: string;
      total_responses: number | string;
      correct_count: number | string;
      average_score: number | string;
    }>) {
      rpcStatsByQuestion.set(row.question_id, {
        total_responses: Number(row.total_responses || 0),
        correct_count: Number(row.correct_count || 0),
        average_score: Number(row.average_score || 0),
      });
    }
  } else {
    const answerDetails = await fetchAllPagedRows<{
      question_id: string;
      is_correct: boolean | null;
      awarded_score: number | null;
    }>((from, to) =>
      admin
        .from("answer_details")
        .select("question_id, is_correct, awarded_score")
        .eq("exam_id", examId)
        .order("id")
        .range(from, to) as unknown as PromiseLike<{
        data: Array<{
          question_id: string;
          is_correct: boolean | null;
          awarded_score: number | null;
        }> | null;
        error: { message: string } | null;
      }>
    );

    const grouped = new Map<string, { total: number; correct: number; sum: number }>();
    for (const d of answerDetails) {
      const curr = grouped.get(d.question_id) || { total: 0, correct: 0, sum: 0 };
      curr.total += 1;
      if (d.is_correct === true) curr.correct += 1;
      curr.sum += Number(d.awarded_score || 0);
      grouped.set(d.question_id, curr);
    }
    for (const [qid, agg] of grouped.entries()) {
      rpcStatsByQuestion.set(qid, {
        total_responses: agg.total,
        correct_count: agg.correct,
        average_score: agg.total > 0 ? Math.round((agg.sum / agg.total) * 100) / 100 : 0,
      });
    }
  }

  // Item analysis
  const itemAnalysis = ((examQuestions || []) as ExamQuestionAnalysisRow[]).map((eq) => {
    const stat = rpcStatsByQuestion.get(eq.question_id);
    const totalAttempts = stat?.total_responses ?? 0;
    const correctCount = stat?.correct_count ?? 0;
    const avgScore = stat?.average_score ?? 0;
    return {
      question_id: eq.question_id,
      question_order: eq.question_order,
      question_type: eq.questions?.question_type || "single_choice",
      difficulty: eq.questions?.difficulty || "medium",
      stem_plain: eq.questions?.stem_plain || "",
      max_weight: Number(eq.weight),
      total_responses: totalAttempts,
      correct_count: correctCount,
      correct_rate: totalAttempts > 0 ? Math.round((correctCount / totalAttempts) * 10000) / 100 : 0,
      average_score: avgScore,
    };
  });

  return NextResponse.json({
    exam,
    stats,
    results: rows,
    manualQueue: manualList,
    itemAnalysis,
  });
}
