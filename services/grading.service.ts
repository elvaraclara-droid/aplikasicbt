import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { gradeQuestionResponse } from "@/lib/grading/auto-grader";
import { selectAssignedExamQuestionsForGrading } from "@/lib/exams/question-selection";
import { recordAuditLog } from "@/lib/security/audit";
import type { McmaScoringMode, QuestionType, UserRole } from "@/types/database";

export async function gradeAttemptOnServer(attemptId: string) {
  const admin = createSupabaseAdminClient();

  const { data: attempt, error: attemptErr } = await admin
    .from("exam_attempts")
    .select("id, school_id, exam_id, session_id, student_id, question_sequence")
    .eq("id", attemptId)
    .single();

  if (attemptErr || !attempt) {
    throw new Error("Attempt tidak ditemukan untuk proses penilaian.");
  }

  const [
    { data: exam, error: examErr },
    { data: examQuestions, error: eqErr },
    { data: initialAnswers, error: ansErr },
    { data: existingManualRows },
  ] = await Promise.all([
    admin
      .from("exams")
      .select(
        "id, passing_score, mcma_scoring_mode, allow_negative_score, show_result_immediately, results_published"
      )
      .eq("id", attempt.exam_id)
      .single(),
    admin
      .from("exam_questions")
      .select("question_id, weight, question_order")
      .eq("exam_id", attempt.exam_id)
      .order("question_order", { ascending: true }),
    admin
      .from("student_answers")
      .select(
        "id, question_id, selected_option_id, selected_option_ids, statement_answers, essay_answer"
      )
      .eq("attempt_id", attempt.id),
    admin
      .from("manual_grading")
      .select("id, question_id, status, awarded_score")
      .eq("attempt_id", attempt.id),
  ]);

  if (examErr || eqErr || ansErr || !exam || !examQuestions) {
    throw new Error("Data soal atau jawaban ujian tidak ditemukan.");
  }

  const assignedExamQuestions = selectAssignedExamQuestionsForGrading(
    examQuestions,
    attempt.question_sequence
  );

  if (assignedExamQuestions.length === 0) {
    throw new Error("Tidak ada soal yang terhubung pada attempt ini.");
  }

  const questionIds = assignedExamQuestions.map((eq) => eq.question_id);
  const existingAnswerQids = new Set((initialAnswers || []).map((a) => a.question_id));
  const nowIso = new Date().toISOString();

  // Ensure every assigned question has a locked student_answers row so blank essays
  // enter manual_grading and item analysis reflects true denominator across all attempts.
  const missingPlaceholderAnswers = questionIds
    .filter((qId) => !existingAnswerQids.has(qId))
    .map((qId) => ({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      session_id: attempt.session_id,
      student_id: attempt.student_id,
      attempt_id: attempt.id,
      question_id: qId,
      selected_option_id: null,
      selected_option_ids: [] as string[],
      statement_answers: {},
      essay_answer: null,
      is_flagged: false,
      is_answered: false,
      answer_version: 1,
      idempotency_key: `system-blank:${attempt.id}:${qId}`,
      status: "locked",
      server_timestamp: nowIso,
    }));

  if (missingPlaceholderAnswers.length > 0) {
    const { error: placeholderErr } = await admin
      .from("student_answers")
      .upsert(missingPlaceholderAnswers, {
        onConflict: "attempt_id,question_id",
        ignoreDuplicates: true,
      });
    if (placeholderErr) {
      throw new Error(placeholderErr.message);
    }
  }

  const [
    { data: finalAnswers, error: finalAnsErr },
    { data: questions },
    { data: options },
    { data: statements },
  ] = await Promise.all([
    missingPlaceholderAnswers.length > 0
      ? admin
          .from("student_answers")
          .select(
            "id, question_id, selected_option_id, selected_option_ids, statement_answers, essay_answer"
          )
          .eq("attempt_id", attempt.id)
      : Promise.resolve({ data: initialAnswers, error: null }),
    admin
      .from("questions")
      .select("id, question_type, mcma_scoring_mode, allow_negative_score")
      .in("id", questionIds),
    admin
      .from("question_options")
      .select("id, question_id, is_correct")
      .in("question_id", questionIds),
    admin
      .from("question_statements")
      .select("id, question_id, is_true, weight")
      .in("question_id", questionIds),
  ]);

  if (finalAnsErr) {
    throw new Error(finalAnsErr.message);
  }

  const questionMap = new Map((questions || []).map((q) => [q.id, q]));
  const answerMap = new Map((finalAnswers || []).map((a) => [a.question_id, a]));
  const manualMap = new Map((existingManualRows || []).map((m) => [m.question_id, m]));

  // Pre-group options and statements by question_id to keep grading O(N)
  const optionsByQuestion = new Map<string, Array<{ id: string; is_correct: boolean }>>();
  for (const opt of options || []) {
    const list = optionsByQuestion.get(opt.question_id) || [];
    list.push({ id: opt.id, is_correct: Boolean(opt.is_correct) });
    optionsByQuestion.set(opt.question_id, list);
  }

  const statementsByQuestion = new Map<
    string,
    Array<{ id: string; is_true: boolean; weight: number }>
  >();
  for (const stmt of statements || []) {
    const list = statementsByQuestion.get(stmt.question_id) || [];
    list.push({
      id: stmt.id,
      is_true: Boolean(stmt.is_true),
      weight: Number(stmt.weight),
    });
    statementsByQuestion.set(stmt.question_id, list);
  }

  let autoScore = 0;
  let manualScore = 0;
  let maxPossibleScore = 0;
  let hasPendingManual = false;

  const answerDetailRows: Array<Record<string, unknown>> = [];
  const pendingManualSpecs: Array<{ questionId: string; maxScore: number }> = [];

  for (const eq of assignedExamQuestions) {
    const q = questionMap.get(eq.question_id);
    if (!q) continue;

    const ans = answerMap.get(q.id);
    const result = gradeQuestionResponse(
      {
        questionId: q.id,
        questionType: q.question_type as QuestionType,
        weight: Number(eq.weight),
        mcmaScoringMode: (q.mcma_scoring_mode || exam.mcma_scoring_mode) as McmaScoringMode,
        allowNegativeScore: Boolean(exam.allow_negative_score || q.allow_negative_score),
        options: optionsByQuestion.get(q.id) || [],
        statements: statementsByQuestion.get(q.id) || [],
      },
      ans && (ans.selected_option_id || ans.selected_option_ids?.length || Object.keys(ans.statement_answers || {}).length || ans.essay_answer !== null)
        ? {
            selectedOptionId: ans.selected_option_id,
            selectedOptionIds: ans.selected_option_ids || [],
            statementAnswers: (ans.statement_answers || {}) as Record<string, boolean>,
            essayAnswer: ans.essay_answer,
          }
        : null
    );

    maxPossibleScore += result.maxScore;

    const existingManual = manualMap.get(q.id);
    let detailAwardedScore = result.awardedScore;
    let detailIsCorrect = result.isCorrect;
    let detailGradingStatus: "auto_graded" | "pending_manual" | "manual_graded" =
      result.gradingStatus;

    if (result.gradingStatus === "pending_manual") {
      if (existingManual?.status === "graded") {
        // Preserve already-graded manual score on idempotent re-grading runs
        const gradedVal = Number(existingManual.awarded_score || 0);
        manualScore += gradedVal;
        detailAwardedScore = gradedVal;
        detailIsCorrect = result.maxScore > 0 ? gradedVal >= result.maxScore * 0.5 : false;
        detailGradingStatus = "manual_graded";
      } else {
        hasPendingManual = true;
        pendingManualSpecs.push({ questionId: q.id, maxScore: result.maxScore });
      }
    } else {
      autoScore += result.awardedScore;
    }

    if (ans) {
      answerDetailRows.push({
        school_id: attempt.school_id,
        exam_id: attempt.exam_id,
        attempt_id: attempt.id,
        student_id: attempt.student_id,
        student_answer_id: ans.id,
        question_id: q.id,
        max_score: result.maxScore,
        awarded_score: detailAwardedScore,
        is_correct: detailIsCorrect,
        grading_status: detailGradingStatus,
        evaluation_breakdown: result.breakdown,
        server_timestamp: nowIso,
      });
    }
  }

  // Batch upsert answer_details in 1 PostgREST call (eliminates N+1 sequential awaits)
  const detailIdByQuestion = new Map<string, string>();
  if (answerDetailRows.length > 0) {
    const { data: upsertedDetails, error: detailErr } = await admin
      .from("answer_details")
      .upsert(answerDetailRows, { onConflict: "attempt_id,question_id" })
      .select("id, question_id");

    if (detailErr) {
      throw new Error(detailErr.message);
    }
    for (const d of upsertedDetails || []) {
      detailIdByQuestion.set(d.question_id, d.id);
    }
  }

  // Batch upsert pending manual_grading entries (including unanswered essays)
  if (pendingManualSpecs.length > 0) {
    const manualUpserts = pendingManualSpecs.map((spec) => ({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      attempt_id: attempt.id,
      student_id: attempt.student_id,
      question_id: spec.questionId,
      answer_detail_id: detailIdByQuestion.get(spec.questionId) ?? null,
      max_score: spec.maxScore,
      awarded_score: 0,
      status: "pending",
    }));

    const { error: manErr } = await admin
      .from("manual_grading")
      .upsert(manualUpserts, { onConflict: "attempt_id,question_id" });
    if (manErr) {
      throw new Error(manErr.message);
    }
  }

  const totalScore = Math.round((autoScore + manualScore) * 100) / 100;
  const rawPct =
    maxPossibleScore > 0
      ? Math.round(((totalScore / maxPossibleScore) * 100) * 100) / 100
      : 0;
  const percentage = Math.max(0, rawPct);
  const isPassed = percentage >= Number(exam.passing_score);
  const gradingStatus = hasPendingManual ? "needs_manual" : "completed";
  const shouldPublish = Boolean(
    exam.results_published || (exam.show_result_immediately && !hasPendingManual)
  );

  const { data: examResult, error: resErr } = await admin
    .from("exam_results")
    .upsert(
      {
        school_id: attempt.school_id,
        exam_id: attempt.exam_id,
        session_id: attempt.session_id,
        student_id: attempt.student_id,
        attempt_id: attempt.id,
        auto_score: Math.round(autoScore * 100) / 100,
        manual_score: Math.round(manualScore * 100) / 100,
        total_score: totalScore,
        max_possible_score: Math.round(maxPossibleScore * 100) / 100,
        percentage,
        is_passed: isPassed,
        grading_status: gradingStatus,
        is_published: shouldPublish,
        published_at: shouldPublish ? nowIso : null,
        server_timestamp: nowIso,
      },
      { onConflict: "attempt_id" }
    )
    .select("*")
    .single();

  if (resErr) {
    throw new Error(resErr.message);
  }

  return examResult;
}

export async function applyManualGradeScore(params: {
  manualGradingId: string;
  awardedScore: number;
  graderNote: string;
  reason: string;
  actorId: string;
  actorRole: UserRole;
  schoolId: string | null;
}) {
  const admin = createSupabaseAdminClient();

  let findQuery = admin
    .from("manual_grading")
    .select("*")
    .eq("id", params.manualGradingId);

  if (params.actorRole !== "super_admin") {
    if (!params.schoolId) {
      throw new Error("school_id diperlukan.");
    }
    findQuery = findQuery.eq("school_id", params.schoolId);
  }

  const { data: item, error: findErr } = await findQuery.single();

  if (findErr || !item) {
    throw new Error("Item penilaian manual tidak ditemukan.");
  }

  if (params.awardedScore < 0 || params.awardedScore > Number(item.max_score)) {
    throw new Error(`Skor harus berada antara 0 hingga ${item.max_score}.`);
  }

  const nowIso = new Date().toISOString();

  const { error: updManErr } = await admin
    .from("manual_grading")
    .update({
      awarded_score: params.awardedScore,
      grader_note: params.graderNote,
      status: "graded",
      graded_by: params.actorId,
      graded_at: nowIso,
    })
    .eq("id", item.id);

  if (updManErr) {
    throw new Error(updManErr.message);
  }

  if (item.answer_detail_id) {
    const { error: detErr } = await admin
      .from("answer_details")
      .update({
        awarded_score: params.awardedScore,
        grading_status: "manual_graded",
        is_correct: Number(item.max_score) > 0 && params.awardedScore >= Number(item.max_score) * 0.5,
        updated_by: params.actorId,
      })
      .eq("id", item.answer_detail_id);
    if (detErr) throw new Error(detErr.message);
  }

  const { error: histErr } = await admin.from("grading_history").insert({
    school_id: item.school_id,
    exam_id: item.exam_id,
    attempt_id: item.attempt_id,
    question_id: item.question_id,
    previous_score: item.awarded_score,
    new_score: params.awardedScore,
    reason: params.reason || params.graderNote || "Penilaian manual guru",
    changed_by: params.actorId,
  });
  if (histErr) throw new Error(histErr.message);

  // Recalculate attempt totals & auto-publish if exam allows immediate result display
  const [{ data: allManual }, { data: currentResult }, { data: exam }] = await Promise.all([
    admin
      .from("manual_grading")
      .select("awarded_score, status")
      .eq("attempt_id", item.attempt_id),
    admin
      .from("exam_results")
      .select("*")
      .eq("attempt_id", item.attempt_id)
      .single(),
    admin
      .from("exams")
      .select("passing_score, show_result_immediately, results_published")
      .eq("id", item.exam_id)
      .single(),
  ]);

  if (currentResult && exam) {
    const manualTotal = (allManual || []).reduce(
      (sum, m) => sum + Number(m.awarded_score || 0),
      0
    );
    const anyPending = (allManual || []).some((m) => m.status === "pending");
    const totalScore = Math.round((Number(currentResult.auto_score) + manualTotal) * 100) / 100;
    const maxScore = Number(currentResult.max_possible_score);
    const rawPct =
      maxScore > 0 ? Math.round(((totalScore / maxScore) * 100) * 100) / 100 : 0;
    const percentage = Math.max(0, rawPct);

    const shouldPublish = Boolean(
      currentResult.is_published ||
        exam.results_published ||
        (exam.show_result_immediately && !anyPending)
    );

    const { error: resUpdErr } = await admin
      .from("exam_results")
      .update({
        manual_score: Math.round(manualTotal * 100) / 100,
        total_score: totalScore,
        percentage,
        is_passed: percentage >= Number(exam.passing_score),
        grading_status: anyPending ? "needs_manual" : "completed",
        is_published: shouldPublish,
        published_at: shouldPublish ? currentResult.published_at || nowIso : null,
        updated_by: params.actorId,
      })
      .eq("id", currentResult.id);

    if (resUpdErr) throw new Error(resUpdErr.message);
  }

  await recordAuditLog({
    schoolId: item.school_id,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: "MANUAL_GRADE_UPDATED",
    entityType: "manual_grading",
    entityId: item.id,
    metadata: {
      attempt_id: item.attempt_id,
      previous_score: item.awarded_score,
      new_score: params.awardedScore,
    },
  });

  return { ok: true };
}
