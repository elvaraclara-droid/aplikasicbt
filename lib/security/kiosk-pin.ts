import crypto from "crypto";

export const DEFAULT_KIOSK_EXIT_PIN = "CBT2026";

/**
 * Trims surrounding whitespace from a Kiosk PIN without altering case.
 */
export function normalizeKioskPin(raw: string): string {
  return raw.trim();
}

/**
 * Validates per-school Kiosk exit/unlock PIN formatting for Admin UI and API persistence.
 */
export function validateKioskPinFormat(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizeKioskPin(raw);
  if (normalized.length < 4 || normalized.length > 32) {
    return {
      valid: false,
      normalized,
      error: "PIN Pengawas Kiosk harus terdiri dari 4 hingga 32 karakter.",
    };
  }
  if (/\s/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "PIN Pengawas Kiosk tidak boleh mengandung spasi.",
    };
  }
  if (!/^[A-Za-z0-9!@#$%^&*._-]+$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "PIN hanya boleh berisi huruf, angka, atau simbol standar (!@#$%^&*._-).",
    };
  }
  return { valid: true, normalized };
}

/**
 * Constant-time PIN comparison to prevent timing side-channels.
 */
export function verifyKioskPinMatch(providedPin: string, storedPin: string): boolean {
  const a = Buffer.from(normalizeKioskPin(providedPin), "utf8");
  const b = Buffer.from(normalizeKioskPin(storedPin), "utf8");
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
