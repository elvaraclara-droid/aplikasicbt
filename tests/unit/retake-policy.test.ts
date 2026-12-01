import { describe, it, expect } from "vitest";
import { selectAuthoritativeResultPerStudent } from "@/lib/exam/retake-policy";

describe("Retake Policy Authoritative Result Selection", () => {
  const sampleResults = [
    {
      student_id: "stu-1",
      attempt_id: "att-1a",
      percentage: 70,
      total_score: 70,
      is_published: false,
      approved_at: null,
      created_at: "2026-06-01T08:00:00.000Z",
      exam_attempts: { attempt_number: 1 },
    },
    {
      student_id: "stu-1",
      attempt_id: "att-1b",
      percentage: 92,
      total_score: 92,
      is_published: false,
      approved_at: null,
      created_at: "2026-06-01T10:00:00.000Z",
      exam_attempts: { attempt_number: 2 },
    },
    {
      student_id: "stu-1",
      attempt_id: "att-1c",
      percentage: 64,
      total_score: 64,
      is_published: true,
      approved_at: "2026-06-01T11:30:00.000Z",
      created_at: "2026-06-01T11:00:00.000Z",
      exam_attempts: { attempt_number: 3 },
    },
    {
      student_id: "stu-2",
      attempt_id: "att-2a",
      percentage: 85,
      total_score: 85,
      is_published: true,
      approved_at: "2026-06-01T09:00:00.000Z",
      created_at: "2026-06-01T09:00:00.000Z",
      exam_attempts: { attempt_number: 1 },
    },
  ];

  it("selects highest percentage attempt for best_score policy and sorts descending", () => {
    const selected = selectAuthoritativeResultPerStudent(sampleResults, "best_score");
    expect(selected).toHaveLength(2);
    expect(selected[0].student_id).toBe("stu-1");
    expect(selected[0].attempt_id).toBe("att-1b");
    expect(selected[0].attempt_count).toBe(3);
    expect(selected[1].student_id).toBe("stu-2");
  });

  it("selects highest attempt_number for latest_score policy", () => {
    const selected = selectAuthoritativeResultPerStudent(sampleResults, "latest_score");
    const stu1 = selected.find((r) => r.student_id === "stu-1");
    expect(stu1?.attempt_id).toBe("att-1c");
    expect(stu1?.percentage).toBe(64);
  });

  it("prefers approved/published results over higher unapproved scores under approved_score", () => {
    const selected = selectAuthoritativeResultPerStudent(sampleResults, "approved_score");
    const stu1 = selected.find((r) => r.student_id === "stu-1");
    expect(stu1?.attempt_id).toBe("att-1c");
  });
});
