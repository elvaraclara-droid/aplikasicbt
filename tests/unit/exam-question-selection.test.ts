import { describe, expect, it } from "vitest";
import {
  buildAttemptQuestionOrder,
  normalizeDisplayedQuestionCount,
  pickRandomSubset,
  selectAssignedExamQuestionsForGrading,
} from "@/lib/exams/question-selection";

describe("Exam Question Pool & Per-Student Subset Selection", () => {
  it("validates displayed question count against selected pool size", () => {
    expect(normalizeDisplayedQuestionCount(50, null)).toEqual({
      valid: true,
      displayedCount: 50,
    });
    expect(normalizeDisplayedQuestionCount(50, 30)).toEqual({
      valid: true,
      displayedCount: 30,
    });

    expect(normalizeDisplayedQuestionCount(0, null).valid).toBe(false);
    expect(normalizeDisplayedQuestionCount(50, 0).valid).toBe(false);
    expect(normalizeDisplayedQuestionCount(50, -3).valid).toBe(false);
    expect(normalizeDisplayedQuestionCount(50, 12.5).valid).toBe(false);
    expect(normalizeDisplayedQuestionCount(50, 51).valid).toBe(false);
  });

  it("samples 30 unique questions from a 50-question pool per attempt", () => {
    const pool = Array.from({ length: 50 }, (_, i) => `q-${i + 1}`);

    const ordered = buildAttemptQuestionOrder({
      poolQuestionIds: pool,
      displayedCount: 30,
      shuffleQuestions: false,
    });
    expect(ordered).toHaveLength(30);
    expect(ordered[0]).toBe("q-1");
    expect(ordered[29]).toBe("q-30");

    const attemptA = buildAttemptQuestionOrder({
      poolQuestionIds: pool,
      displayedCount: 30,
      shuffleQuestions: true,
    });
    const attemptB = buildAttemptQuestionOrder({
      poolQuestionIds: pool,
      displayedCount: 30,
      shuffleQuestions: true,
    });

    expect(attemptA).toHaveLength(30);
    expect(new Set(attemptA).size).toBe(30);
    expect(attemptA.every((id) => pool.includes(id))).toBe(true);

    expect(attemptB).toHaveLength(30);
    expect(new Set(attemptB).size).toBe(30);
    expect(attemptA).not.toEqual(attemptB);
  });

  it("picks an unbiased random subset using custom randomInt in browser/server picker", () => {
    const pool = ["a", "b", "c", "d", "e"];
    const subset = pickRandomSubset(pool, 3);
    expect(subset).toHaveLength(3);
    expect(new Set(subset).size).toBe(3);
    expect(subset.every((x) => pool.includes(x))).toBe(true);
  });

  it("grades only the 30 questions assigned to the student attempt rather than all 50 pool items", () => {
    const examQuestions = Array.from({ length: 50 }, (_, i) => ({
      question_id: `q-${i + 1}`,
      weight: 1,
      question_order: i + 1,
    }));
    const assignedSequence = examQuestions.slice(10, 40).map((q) => q.question_id);

    const gradedSet = selectAssignedExamQuestionsForGrading(
      examQuestions,
      assignedSequence
    );
    expect(gradedSet).toHaveLength(30);
    expect(gradedSet.map((q) => q.question_id)).toEqual(assignedSequence);

    // Legacy attempts without question_sequence fall back safely
    expect(selectAssignedExamQuestionsForGrading(examQuestions, null)).toHaveLength(50);
  });
});
