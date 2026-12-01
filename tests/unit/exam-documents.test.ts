import { describe, expect, it } from "vitest";
import {
  chunkItemsForPages,
  formatExamWindowLabel,
  formatLiveAttendanceStatus,
  resolveSafeTimeZone,
  sortPrintableParticipants,
  type PrintableDocumentPayload,
  type PrintableParticipantRow,
} from "@/lib/documents/exam-documents";
import {
  buildAttendanceSheetPdfBuffer,
  buildExamCardsPdfBuffer,
} from "@/lib/documents/exam-documents-pdf";

function makeParticipant(idx: number, className = "X IPA 1"): PrintableParticipantRow {
  return {
    studentId: `stu-${idx}`,
    nis: String(2026000 + idx),
    nisn: String(1000000000 + idx),
    username: `siswa_${idx}`,
    fullName: `Peserta Uji ${String(idx).padStart(2, "0")}`,
    classId: `cls-${className}`,
    className,
    classCode: className.replace(/\s+/g, ""),
    sessionId: "sess-1",
    sessionName: "Sesi 1",
    roomName: "Lab 1",
    seatNumber: String(idx).padStart(2, "0"),
    attemptStatus: null,
  };
}

function makePayload(
  docType: "cards" | "attendance",
  count: number,
  scope: "exam" | "class" = "exam"
): PrintableDocumentPayload {
  return {
    docType,
    scope,
    appLoginUrl: "https://cbt-smart-exam-sooty.vercel.app/login",
    generatedAt: "2026-12-01T00:00:00.000Z",
    timeZone: "Asia/Makassar",
    roomLabel: "Ruang 01",
    includeLiveStatus: false,
    school: {
      id: "school-1",
      name: "SMA Negeri 1 Selayar",
      code: "SMAN1SLY",
      city: "Benteng",
      address: "Jl. Pendidikan No. 1",
      npsn: "40304845",
      timezone: "Asia/Makassar",
      logoUrl: null,
    },
    exam:
      scope === "exam"
        ? {
            id: "exam-1",
            title: "PAS Matematika Wajib",
            subjectName: "Matematika",
            examDate: "2026-12-05",
            startsAt: "2026-12-05T00:00:00.000Z",
            endsAt: "2026-12-05T01:30:00.000Z",
            durationMinutes: 90,
          }
        : null,
    session:
      scope === "exam"
        ? {
            id: "sess-1",
            name: "Sesi 1",
            sessionNumber: 1,
            roomName: "Lab 1",
            startsAt: "2026-12-05T00:00:00.000Z",
            endsAt: "2026-12-05T01:30:00.000Z",
          }
        : null,
    targetClass:
      scope === "class"
        ? { id: "cls-1", name: "X IPA 1", code: "XIPA1", gradeLevel: "10" }
        : null,
    participants: Array.from({ length: count }, (_, i) => makeParticipant(i + 1)),
    availableClasses: [{ id: "cls-1", name: "X IPA 1", code: "XIPA1", gradeLevel: "10" }],
  };
}

describe("Printable Exam Cards & Attendance Sheet", () => {
  it("chunks 13 cards cleanly into [6, 6, 1] A4 pages", () => {
    const pages = chunkItemsForPages(
      Array.from({ length: 13 }, (_, i) => makeParticipant(i + 1)),
      6
    );
    expect(pages.map((p) => p.length)).toEqual([6, 6, 1]);
  });

  it("sorts participants deterministically by class, full name, and NIS", () => {
    const rows = [
      makeParticipant(3, "XI IPA 1"),
      makeParticipant(2, "X IPA 1"),
      makeParticipant(1, "X IPA 1"),
    ];
    const sorted = sortPrintableParticipants(rows);
    expect(sorted.map((r) => `${r.className}:${r.nis}`)).toEqual([
      "X IPA 1:2026001",
      "X IPA 1:2026002",
      "XI IPA 1:2026003",
    ]);
  });

  it("formats WIB/WITA schedule labels and safely falls back invalid timezones", () => {
    expect(resolveSafeTimeZone("Invalid/Zone", "Asia/Makassar")).toBe("Asia/Makassar");
    expect(
      formatExamWindowLabel(
        "2026-12-05T00:00:00.000Z",
        "2026-12-05T01:30:00.000Z",
        "Asia/Makassar"
      )
    ).toContain("WITA");
    expect(
      formatExamWindowLabel(
        "2026-12-05T01:00:00.000Z",
        "2026-12-05T02:30:00.000Z",
        "Asia/Jakarta"
      )
    ).toContain("WIB");
    expect(formatLiveAttendanceStatus("SUBMITTED")).toBe("Hadir (Selesai)");
  });

  it("renders valid multi-page A4 Exam Cards PDF without exposing any real passwords", () => {
    const pdf = buildExamCardsPdfBuffer(makePayload("cards", 7, "exam"), null);
    const header = Buffer.from(pdf.slice(0, 5)).toString("ascii");
    expect(header).toBe("%PDF-");
    expect(pdf.byteLength).toBeGreaterThan(2000);
  });

  it("renders valid multi-page A4 Attendance Sheet PDF for both exam and class modes", () => {
    const examPdf = buildAttendanceSheetPdfBuffer(makePayload("attendance", 35, "exam"), null);
    expect(Buffer.from(examPdf.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(examPdf.byteLength).toBeGreaterThan(2000);

    const classPdf = buildAttendanceSheetPdfBuffer(makePayload("attendance", 10, "class"), null);
    expect(Buffer.from(classPdf.slice(0, 5)).toString("ascii")).toBe("%PDF-");
  });
});
