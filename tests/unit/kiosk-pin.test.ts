import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  DEFAULT_KIOSK_EXIT_PIN,
  normalizeKioskPin,
  validateKioskPinFormat,
  verifyKioskPinMatch,
} from "@/lib/security/kiosk-pin";

describe("Per-School Kiosk PIN Utilities & Exam Lifecycle Marker", () => {
  it("validates allowed PIN formats and rejects whitespace or overly short/long inputs", () => {
    expect(DEFAULT_KIOSK_EXIT_PIN).toBe("CBT2026");

    expect(normalizeKioskPin("  SMAN10-2026  ")).toBe("SMAN10-2026");
    expect(validateKioskPinFormat("SMAN10-2026")).toEqual({
      valid: true,
      normalized: "SMAN10-2026",
    });

    expect(validateKioskPinFormat("123").valid).toBe(false);
    expect(validateKioskPinFormat("A".repeat(33)).valid).toBe(false);
    expect(validateKioskPinFormat("PIN 2026").valid).toBe(false);
    expect(validateKioskPinFormat("PIN/2026").valid).toBe(false);
  });

  it("compares PINs accurately without case-folding or empty matches", () => {
    expect(verifyKioskPinMatch("CBT2026", "CBT2026")).toBe(true);
    expect(verifyKioskPinMatch("  CBT2026 ", "CBT2026")).toBe(true);
    expect(verifyKioskPinMatch("cbt2026", "CBT2026")).toBe(false);
    expect(verifyKioskPinMatch("", "CBT2026")).toBe(false);
    expect(verifyKioskPinMatch("CBT202", "CBT2026")).toBe(false);
  });

  it("exposes cbtExamState attribute in student exam page for SUBMITTED vs TERMINATED checks", () => {
    const examPagePath = path.join(process.cwd(), "app", "exam", "[attemptId]", "page.tsx");
    const source = fs.readFileSync(examPagePath, "utf8");
    expect(source).toContain("document.documentElement.dataset.cbtExamState");
    expect(source).toContain('"SUBMITTED"');
    expect(source).toContain('"TERMINATED"');
  });
});
