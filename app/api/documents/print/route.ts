import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireRoleApi } from "@/lib/auth/session";
import {
  buildAttendanceSheetPdfBuffer,
  buildExamCardsPdfBuffer,
} from "@/lib/documents/exam-documents-pdf";
import {
  DocumentServiceError,
  loadPrintableDocumentData,
} from "@/services/exam-documents.service";

const querySchema = z.object({
  doc: z.enum(["cards", "attendance"]).default("attendance"),
  format: z.enum(["pdf", "json"]).default("json"),
  examId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  classId: z.string().uuid().optional(),
  schoolId: z.string().uuid().optional(),
  room: z.string().max(80).optional(),
  liveStatus: z.enum(["0", "1", "true", "false"]).optional(),
  tz: z.string().max(64).optional(),
});

function toSafeFileSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "cbt"
  );
}

export async function GET(request: NextRequest) {
  const auth = await requireRoleApi([
    "super_admin",
    "school_admin",
    "teacher",
    "supervisor",
  ]);
  if (!auth.ok) return auth.response;

  const sp = request.nextUrl.searchParams;
  const parsed = querySchema.safeParse({
    doc: sp.get("doc") || undefined,
    format: sp.get("format") || undefined,
    examId: sp.get("examId") || undefined,
    sessionId: sp.get("sessionId") || undefined,
    classId: sp.get("classId") || undefined,
    schoolId: sp.get("schoolId") || undefined,
    room: sp.get("room") || undefined,
    liveStatus: sp.get("liveStatus") || undefined,
    tz: sp.get("tz") || undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Parameter cetak dokumen tidak valid." },
      { status: 400 }
    );
  }

  const q = parsed.data;

  try {
    const { payload, logoAsset } = await loadPrintableDocumentData({
      ctx: auth.ctx,
      docType: q.doc,
      schoolId: q.schoolId,
      examId: q.examId,
      sessionId: q.sessionId,
      classId: q.classId,
      roomLabel: q.room,
      includeLiveStatus: q.liveStatus === "1" || q.liveStatus === "true",
      requestedTimeZone: q.tz,
      withLogoAsset: q.format === "pdf",
    });

    if (q.format === "pdf") {
      const pdfBytes =
        q.doc === "cards"
          ? buildExamCardsPdfBuffer(payload, logoAsset)
          : buildAttendanceSheetPdfBuffer(payload, logoAsset);

      const labelSlug = toSafeFileSlug(
        payload.exam?.title || payload.targetClass?.name || payload.school.code
      );
      const fileName =
        q.doc === "cards"
          ? `kartu-ujian-${labelSlug}.pdf`
          : `daftar-hadir-${labelSlug}.pdf`;

      return new NextResponse(Buffer.from(pdfBytes), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof DocumentServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[DocumentsPrint] Failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Gagal menyiapkan dokumen cetak." },
      { status: 500 }
    );
  }
}
