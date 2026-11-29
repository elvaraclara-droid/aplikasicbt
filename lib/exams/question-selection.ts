export interface NormalizedQuestionCountResult {
  valid: true;
  displayedCount: number;
}

export interface InvalidQuestionCountResult {
  valid: false;
  error: string;
}

/**
 * Unbiased random integer in `[0, maxExclusive)` using Web Crypto CSPRNG
 * (works identically in Node.js server runtimes and modern browsers).
 */
export function csprngRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    while (true) {
      cryptoObj.getRandomValues(buf);
      if (buf[0] < limit) {
        return buf[0] % maxExclusive;
      }
    }
  }
  return Math.floor(Math.random() * maxExclusive);
}

/**
 * Validates optional per-student question count (`question_count`) against the
 * total pool size stored in `exam_questions`.
 */
export function normalizeDisplayedQuestionCount(
  poolSize: number,
  requestedCount?: number | null
): NormalizedQuestionCountResult | InvalidQuestionCountResult {
  if (poolSize < 1) {
    return { valid: false, error: "Pilih minimal 1 soal dari bank soal." };
  }

  if (requestedCount === undefined || requestedCount === null) {
    return { valid: true, displayedCount: poolSize };
  }

  if (!Number.isInteger(requestedCount) || requestedCount < 1) {
    return {
      valid: false,
      error: "Jumlah soal tampil per siswa harus berupa bilangan bulat minimal 1.",
    };
  }

  if (requestedCount > poolSize) {
    return {
      valid: false,
      error: `Jumlah soal tampil per siswa (${requestedCount}) tidak boleh melebihi jumlah soal yang dipilih (${poolSize}).`,
    };
  }

  return { valid: true, displayedCount: requestedCount };
}

/**
 * Picks an unbiased random subset of `count` unique items from `items`.
 */
export function pickRandomSubset<T>(
  items: readonly T[],
  count: number,
  randomInt: (maxExclusive: number) => number = csprngRandomInt
): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (count <= 0 || count >= arr.length) return arr;
  return arr.slice(0, count);
}

/**
 * Builds the exact `question_sequence` stored on a student's `exam_attempts` row.
 * When `displayedCount < poolQuestionIds.length`, each student attempt gets an
 * independent subset of `displayedCount` unique questions from the exam pool.
 */
export function buildAttemptQuestionOrder(params: {
  poolQuestionIds: readonly string[];
  displayedCount: number;
  shuffleQuestions: boolean;
  randomInt?: (maxExclusive: number) => number;
}): string[] {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of params.poolQuestionIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  const limit =
    params.displayedCount > 0 && params.displayedCount < uniqueIds.length
      ? params.displayedCount
      : uniqueIds.length;

  if (!params.shuffleQuestions) {
    return uniqueIds.slice(0, limit);
  }

  return pickRandomSubset(uniqueIds, limit, params.randomInt);
}

/**
 * Filters `exam_questions` to only those present in `attempt.question_sequence` so
 * scoring and `max_possible_score` match the questions actually assigned to the student.
 */
export function selectAssignedExamQuestionsForGrading<T extends { question_id: string }>(
  examQuestions: readonly T[],
  questionSequence: unknown
): T[] {
  if (!Array.isArray(questionSequence) || questionSequence.length === 0) {
    return [...examQuestions];
  }

  const assignedSet = new Set(
    questionSequence.filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  if (assignedSet.size === 0) {
    return [...examQuestions];
  }

  const filtered = examQuestions.filter((eq) => assignedSet.has(eq.question_id));
  return filtered.length > 0 ? filtered : [...examQuestions];
}
