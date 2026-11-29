export interface StudentDeletionGuardInput {
  targetCount: number;
  nonStudentCount: number;
  attemptsCount: number;
  studentsWithHistoryCount: number;
  force: boolean;
}

export type StudentDeletionGuardResult =
  | { allowed: true }
  | {
      allowed: false;
      status: 400 | 403 | 404 | 409;
      requiresForce: boolean;
      attemptsCount: number;
      studentsWithHistoryCount: number;
      error: string;
    };

/**
 * Evaluates whether selected student accounts can be permanently deleted
 * or whether explicit force confirmation is required because exam history exists.
 */
export function evaluateStudentDeletion(
  input: StudentDeletionGuardInput
): StudentDeletionGuardResult {
  if (input.nonStudentCount > 0) {
    return {
      allowed: false,
      status: 403,
      requiresForce: false,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
      error: "Hanya akun dengan role Siswa yang dapat dihapus melalui menu ini.",
    };
  }

  if (input.targetCount === 0) {
    return {
      allowed: false,
      status: 404,
      requiresForce: false,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
      error: "Akun siswa tidak ditemukan pada sekolah ini.",
    };
  }

  if (input.attemptsCount > 0 && !input.force) {
    return {
      allowed: false,
      status: 409,
      requiresForce: true,
      attemptsCount: input.attemptsCount,
      studentsWithHistoryCount: input.studentsWithHistoryCount,
      error: `${input.studentsWithHistoryCount} siswa yang dipilih sudah memiliki ${input.attemptsCount} riwayat pengerjaan ujian. Menghapus permanen akan ikut menghapus seluruh riwayat & nilai ujian siswa tersebut.`,
    };
  }

  return { allowed: true };
}
