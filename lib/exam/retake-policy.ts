import type { RetakePolicy } from "@/types/database";

export interface StudentAttemptResultCandidate {
  student_id: string;
  attempt_id?: string | null;
  percentage?: number | string | null;
  total_score?: number | string | null;
  is_published?: boolean | null;
  approved_at?: string | null;
  created_at?: string | null;
  exam_attempts?:
    | { attempt_number?: number | null }
    | Array<{ attempt_number?: number | null }>
    | null;
}

function getAttemptNumber(row: StudentAttemptResultCandidate): number {
  const joined = Array.isArray(row.exam_attempts)
    ? row.exam_attempts[0]
    : row.exam_attempts;
  return Number(joined?.attempt_number ?? 1);
}

function getCreatedAtMs(row: StudentAttemptResultCandidate): number {
  if (!row.created_at) return 0;
  const parsed = Date.parse(row.created_at);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getPercentage(row: StudentAttemptResultCandidate): number {
  return Number(row.percentage ?? 0);
}

function compareByLatest<T extends StudentAttemptResultCandidate>(a: T, b: T): number {
  const attemptDiff = getAttemptNumber(b) - getAttemptNumber(a);
  if (attemptDiff !== 0) return attemptDiff;
  return getCreatedAtMs(b) - getCreatedAtMs(a);
}

/**
 * Selects a single authoritative result per student for multi-attempt exams
 * according to the exam's configured `retake_policy`.
 */
export function selectAuthoritativeResultPerStudent<
  T extends StudentAttemptResultCandidate,
>(rows: readonly T[], policy: RetakePolicy = "best_score"): Array<T & { attempt_count: number }> {
  const grouped = new Map<string, T[]>();

  for (const row of rows) {
    if (!row.student_id) continue;
    const list = grouped.get(row.student_id);
    if (list) {
      list.push(row);
    } else {
      grouped.set(row.student_id, [row]);
    }
  }

  const selected: Array<T & { attempt_count: number }> = [];

  for (const candidateRows of grouped.values()) {
    const sorted = [...candidateRows];
    if (policy === "latest_score") {
      sorted.sort(compareByLatest);
    } else if (policy === "approved_score") {
      sorted.sort((a, b) => {
        const aApproved = Boolean(a.approved_at || a.is_published) ? 1 : 0;
        const bApproved = Boolean(b.approved_at || b.is_published) ? 1 : 0;
        if (bApproved !== aApproved) return bApproved - aApproved;
        return compareByLatest(a, b);
      });
    } else {
      // default: best_score (highest percentage, tie-break by latest attempt)
      sorted.sort((a, b) => {
        const pctDiff = getPercentage(b) - getPercentage(a);
        if (pctDiff !== 0) return pctDiff;
        const scoreDiff = Number(b.total_score ?? 0) - Number(a.total_score ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
        return compareByLatest(a, b);
      });
    }

    selected.push({
      ...sorted[0],
      attempt_count: candidateRows.length,
    });
  }

  selected.sort((a, b) => getPercentage(b) - getPercentage(a));
  return selected;
}
