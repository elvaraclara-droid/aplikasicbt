import { describe, expect, it } from "vitest";
import { evaluateStudentDeletion } from "@/lib/users/student-deletion-guard";

describe("Student Deletion Guard", () => {
  it("blocks deleting non-student roles through the student deletion guard", () => {
    const res = evaluateStudentDeletion({
      targetCount: 1,
      nonStudentCount: 1,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
      force: true,
    });
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.status).toBe(403);
      expect(res.requiresForce).toBe(false);
    }
  });

  it("returns 404 when no matching student exists in the school", () => {
    const res = evaluateStudentDeletion({
      targetCount: 0,
      nonStudentCount: 0,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
      force: false,
    });
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.status).toBe(404);
      expect(res.requiresForce).toBe(false);
    }
  });

  it("allows immediate deletion when selected students have no exam attempts", () => {
    const res = evaluateStudentDeletion({
      targetCount: 25,
      nonStudentCount: 0,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
      force: false,
    });
    expect(res).toEqual({ allowed: true });
  });

  it("requires explicit force confirmation when students already have exam attempts", () => {
    const blocked = evaluateStudentDeletion({
      targetCount: 3,
      nonStudentCount: 0,
      attemptsCount: 2,
      studentsWithHistoryCount: 1,
      force: false,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.status).toBe(409);
      expect(blocked.requiresForce).toBe(true);
      expect(blocked.attemptsCount).toBe(2);
      expect(blocked.studentsWithHistoryCount).toBe(1);
    }

    const forced = evaluateStudentDeletion({
      targetCount: 3,
      nonStudentCount: 0,
      attemptsCount: 2,
      studentsWithHistoryCount: 1,
      force: true,
    });
    expect(forced).toEqual({ allowed: true });
  });
});
