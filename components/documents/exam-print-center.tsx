"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ClipboardList,
  Download,
  IdCard,
  Loader2,
  Printer,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { SchoolLogo } from "@/components/branding/app-logo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, SelectNative } from "@/components/ui/input";
import {
  chunkItemsForPages,
  formatExamWindowLabel,
  type PrintableClassInfo,
  type PrintableDocumentPayload,
  type PrintableDocumentType,
} from "@/lib/documents/exam-documents";

interface ExamSessionOption {
  id: string;
  name: string;
  session_number: number;
  room_name?: string | null;
  starts_at: string;
  ends_at: string;
}

interface ExamOption {
  id: string;
  title: string;
  status: string;
  subjects?: { name?: string } | null;
  exam_sessions?: ExamSessionOption[];
}

export interface ExamPrintCenterProps {
  title: string;
  description: string;
  allowClassScope?: boolean;
  attendanceOnly?: boolean;
  initialDocType?: PrintableDocumentType;
  initialExamId?: string;
  initialClassId?: string;
  backHref?: string;
  backLabel?: string;
}

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Makassar";
  } catch {
    return "Asia/Makassar";
  }
}

export function ExamPrintCenter({
  title,
  description,
  allowClassScope = false,
  attendanceOnly = false,
  initialDocType = "cards",
  initialExamId = "",
  initialClassId = "",
  backHref,
  backLabel,
}: ExamPrintCenterProps) {
  const [docType, setDocType] = useState<PrintableDocumentType>(
    attendanceOnly ? "attendance" : initialDocType
  );
  const [scope, setScope] = useState<"exam" | "class">(
    !initialExamId && initialClassId && allowClassScope ? "class" : "exam"
  );
  const [exams, setExams] = useState<ExamOption[]>([]);
  const [classes, setClasses] = useState<PrintableClassInfo[]>([]);
  const [selectedExamId, setSelectedExamId] = useState(initialExamId);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [selectedClassId, setSelectedClassId] = useState(initialClassId);
  const [roomLabel, setRoomLabel] = useState("");
  const [includeLiveStatus, setIncludeLiveStatus] = useState(false);

  const [metaLoading, setMetaLoading] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [payload, setPayload] = useState<PrintableDocumentPayload | null>(null);

  const effectiveDocType: PrintableDocumentType = attendanceOnly ? "attendance" : docType;

  useEffect(() => {
    let cancelled = false;
    async function loadOptions() {
      setMetaLoading(true);
      try {
        const [exRes, acRes] = await Promise.all([
          fetch("/api/exams"),
          allowClassScope ? fetch("/api/admin/academic") : Promise.resolve(null),
        ]);
        const exData = await exRes.json().catch(() => ({}));
        const examList: ExamOption[] = exData.exams || [];

        let classList: PrintableClassInfo[] = [];
        if (acRes && acRes.ok) {
          const acData = await acRes.json().catch(() => ({}));
          classList = (acData.classes || [])
            .filter((c: { status?: string }) => c.status !== "archived" && c.status !== "inactive")
            .map((c: { id: string; name: string; code: string; grade_level: string }) => ({
              id: c.id,
              name: c.name,
              code: c.code,
              gradeLevel: c.grade_level,
            }));
        }

        if (cancelled) return;
        setExams(examList);
        if (classList.length > 0) setClasses(classList);

        if (!initialExamId && examList.length > 0) {
          setSelectedExamId(examList[0].id);
        } else if (examList.length === 0 && allowClassScope) {
          setScope("class");
        }
      } catch {
        if (!cancelled) toast.error("Gagal memuat daftar ujian dan kelas.");
      } finally {
        if (!cancelled) setMetaLoading(false);
      }
    }
    void loadOptions();
    return () => {
      cancelled = true;
    };
  }, [allowClassScope, initialExamId]);

  const activeExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) || null,
    [exams, selectedExamId]
  );

  const sessionsForExam = useMemo(
    () =>
      [...(activeExam?.exam_sessions || [])].sort(
        (a, b) => (a.session_number || 0) - (b.session_number || 0)
      ),
    [activeExam]
  );

  const buildApiUrl = useCallback(
    (format: "json" | "pdf") => {
      const qs = new URLSearchParams();
      qs.set("doc", effectiveDocType);
      qs.set("format", format);
      qs.set("tz", getBrowserTimeZone());
      if (scope === "exam" && selectedExamId) {
        qs.set("examId", selectedExamId);
        if (selectedSessionId) qs.set("sessionId", selectedSessionId);
      }
      if (selectedClassId) qs.set("classId", selectedClassId);
      if (roomLabel.trim()) qs.set("room", roomLabel.trim());
      if (effectiveDocType === "attendance" && includeLiveStatus) {
        qs.set("liveStatus", "1");
      }
      return `/api/documents/print?${qs.toString()}`;
    },
    [
      effectiveDocType,
      includeLiveStatus,
      roomLabel,
      scope,
      selectedClassId,
      selectedExamId,
      selectedSessionId,
    ]
  );

  const loadPreview = useCallback(async () => {
    if (metaLoading) return;
    if (scope === "exam" && !selectedExamId) {
      setPayload(null);
      return;
    }
    setPreviewLoading(true);
    try {
      const res = await fetch(buildApiUrl("json"));
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Gagal memuat pratinjau dokumen.");
        setPayload(null);
        return;
      }
      setPayload(data as PrintableDocumentPayload);
      if (Array.isArray(data?.availableClasses) && data.availableClasses.length > 0) {
        setClasses(data.availableClasses);
      }
    } catch {
      toast.error("Koneksi bermasalah saat memuat data cetak.");
    } finally {
      setPreviewLoading(false);
    }
  }, [buildApiUrl, metaLoading, scope, selectedExamId]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  async function handleDownloadPdf() {
    setDownloadingPdf(true);
    try {
      const res = await fetch(buildApiUrl("pdf"));
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        toast.error(errJson?.error || "Gagal membuat PDF A4.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="([^"]+)"/i);
      const fileName =
        match?.[1] ||
        (effectiveDocType === "cards"
          ? "kartu-ujian-cbt.pdf"
          : "daftar-hadir-cbt.pdf");

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`PDF ${fileName} berhasil diunduh.`);
    } catch {
      toast.error("Gagal mengunduh file PDF.");
    } finally {
      setDownloadingPdf(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Page Header & Controls (hidden during browser print) */}
      <div className="space-y-4 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            {backHref && (
              <Link
                href={backHref}
                className="mb-1 inline-flex items-center gap-1.5 text-xs font-medium text-blue-800 hover:underline"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {backLabel || "Kembali"}
              </Link>
            )}
            <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
            <p className="text-sm text-slate-500">{description}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadPreview()}
              disabled={previewLoading}
            >
              <RefreshCw className={`h-4 w-4 ${previewLoading ? "animate-spin" : ""}`} />
              Muat Ulang Data
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => window.print()}
              disabled={!payload || payload.participants.length === 0}
            >
              <Printer className="h-4 w-4" />
              Cetak Sekarang (Browser)
            </Button>
            <Button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={downloadingPdf || !payload || payload.participants.length === 0}
            >
              {downloadingPdf ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              Download PDF A4
            </Button>
          </div>
        </div>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Pengaturan Dokumen Cetak</CardTitle>
            <CardDescription>
              Pilih jenis dokumen, ujian/sesi atau kelas, lalu unduh sebagai PDF A4 ber-Kop
              Sekolah atau cetak langsung dari browser.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {!attendanceOnly && (
                <Button
                  type="button"
                  size="sm"
                  variant={effectiveDocType === "cards" ? "default" : "outline"}
                  onClick={() => setDocType("cards")}
                >
                  <IdCard className="h-4 w-4" />
                  Kartu Ujian Siswa (6 / Lembar A4)
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={effectiveDocType === "attendance" ? "default" : "outline"}
                onClick={() => setDocType("attendance")}
              >
                <ClipboardList className="h-4 w-4" />
                Format Absen / Daftar Hadir Siswa
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {allowClassScope && (
                <div className="space-y-1">
                  <Label>Sumber Peserta</Label>
                  <SelectNative
                    value={scope}
                    onChange={(e) => {
                      const next = e.target.value as "exam" | "class";
                      setScope(next);
                      if (next === "exam" && !selectedExamId && exams[0]) {
                        setSelectedExamId(exams[0].id);
                      }
                    }}
                  >
                    <option value="exam">Per Ujian & Sesi</option>
                    <option value="class">Per Kelas (Umum)</option>
                  </SelectNative>
                </div>
              )}

              {scope === "exam" && (
                <>
                  <div className="space-y-1">
                    <Label>Pilih Ujian</Label>
                    <SelectNative
                      value={selectedExamId}
                      onChange={(e) => {
                        setSelectedExamId(e.target.value);
                        setSelectedSessionId("");
                      }}
                    >
                      {exams.length === 0 ? (
                        <option value="">Belum ada ujian</option>
                      ) : (
                        exams.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            {ex.title} ({ex.status})
                          </option>
                        ))
                      )}
                    </SelectNative>
                  </div>
                  <div className="space-y-1">
                    <Label>Filter Sesi</Label>
                    <SelectNative
                      value={selectedSessionId}
                      onChange={(e) => setSelectedSessionId(e.target.value)}
                    >
                      <option value="">Semua Sesi Ujian</option>
                      {sessionsForExam.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                          {s.room_name ? ` (${s.room_name})` : ""}
                        </option>
                      ))}
                    </SelectNative>
                  </div>
                </>
              )}

              <div className="space-y-1">
                <Label>Filter Kelas / Rombel</Label>
                <SelectNative
                  value={selectedClassId}
                  onChange={(e) => setSelectedClassId(e.target.value)}
                >
                  <option value="">Semua Kelas</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </SelectNative>
              </div>

              <div className="space-y-1">
                <Label>Label Ruang (Opsional)</Label>
                <Input
                  placeholder="Contoh: Ruang 01 / Lab A"
                  maxLength={80}
                  value={roomLabel}
                  onChange={(e) => setRoomLabel(e.target.value)}
                />
              </div>
            </div>

            {effectiveDocType === "attendance" && scope === "exam" && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={includeLiveStatus}
                  onChange={(e) => setIncludeLiveStatus(e.target.checked)}
                />
                Isi kolom Keterangan dengan status kehadiran live dari CBT (kosongkan jika untuk
                absensi tulis tangan pengawas)
              </label>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Preview Body */}
      {previewLoading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-sm text-slate-500 print:hidden">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          Menyiapkan pratinjau dokumen cetak...
        </div>
      ) : !payload || payload.participants.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white py-14 text-center text-sm text-slate-500 print:hidden">
          {scope === "exam" && !selectedExamId
            ? "Silakan pilih ujian terlebih dahulu atau ubah sumber peserta ke Per Kelas."
            : "Belum ada siswa terdaftar pada filter ujian/sesi/kelas yang dipilih."}
        </div>
      ) : effectiveDocType === "cards" ? (
        <ExamCardsPreview payload={payload} />
      ) : (
        <AttendanceSheetPreview payload={payload} />
      )}
    </div>
  );
}

function ExamCardsPreview({ payload }: { payload: PrintableDocumentPayload }) {
  const pages = chunkItemsForPages(payload.participants, 6);
  const hostLabel = payload.appLoginUrl.replace(/^https?:\/\//i, "");

  return (
    <div className="space-y-6 print:space-y-0">
      <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900 print:hidden">
        Menampilkan <strong>{payload.participants.length} kartu ujian</strong> ({pages.length}{" "}
        halaman A4, 6 kartu per lembar). Kolom password dibiarkan kosong/sesuai kartu akun demi
        keamanan database.
      </div>

      {pages.map((cards, pageIdx) => (
        <div
          key={`card-page-${pageIdx}`}
          className={`mx-auto max-w-[210mm] rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none ${
            pageIdx < pages.length - 1 ? "cbt-print-page-break" : ""
          }`}
        >
          <div className="grid gap-3 md:grid-cols-2 print:grid-cols-2 print:gap-3">
            {cards.map((student) => {
              const effectiveRoom =
                payload.roomLabel || student.roomName || payload.session?.roomName;
              const schedStarts = payload.session?.startsAt || payload.exam?.startsAt;
              const schedEnds = payload.session?.endsAt || payload.exam?.endsAt;

              return (
                <div
                  key={`${student.studentId}-${student.sessionId || "cls"}`}
                  className="cbt-print-avoid-break flex flex-col justify-between rounded-lg border border-blue-900/70 bg-white p-3 text-[11px] leading-snug text-slate-900"
                >
                  <div>
                    {/* Mini Kop */}
                    <div className="mb-2 flex items-center gap-2 border-b border-blue-200 bg-blue-50/70 px-2 py-1.5">
                      <SchoolLogo
                        logoUrl={payload.school.logoUrl}
                        schoolName={payload.school.name}
                        className="h-8 w-8 rounded border-slate-300"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[10px] font-bold text-slate-900 uppercase">
                          {payload.school.name}
                        </p>
                        <p className="text-[10px] font-bold tracking-wide text-blue-900">
                          KARTU PESERTA UJIAN CBT
                        </p>
                      </div>
                    </div>

                    {/* Details */}
                    <table className="w-full text-[11px]">
                      <tbody>
                        <tr>
                          <td className="w-20 py-0.5 text-slate-600">Nama</td>
                          <td className="w-2">:</td>
                          <td className="font-bold text-slate-950">{student.fullName}</td>
                        </tr>
                        <tr>
                          <td className="py-0.5 text-slate-600">NIS / NISN</td>
                          <td>:</td>
                          <td>
                            {student.nis}
                            {student.nisn ? ` / ${student.nisn}` : ""}
                          </td>
                        </tr>
                        <tr>
                          <td className="py-0.5 text-slate-600">Kelas</td>
                          <td>:</td>
                          <td>{student.className}</td>
                        </tr>
                        <tr>
                          <td className="py-0.5 text-slate-600">Username</td>
                          <td>:</td>
                          <td className="font-mono font-bold text-blue-900">
                            {student.username}
                          </td>
                        </tr>
                        <tr>
                          <td className="py-0.5 text-slate-600">Password</td>
                          <td>:</td>
                          <td className="text-slate-600">
                            .................. (sesuai kartu akun)
                          </td>
                        </tr>
                        {payload.exam && (
                          <>
                            <tr>
                              <td className="py-0.5 text-slate-600">Ujian</td>
                              <td>:</td>
                              <td className="font-medium">
                                {payload.exam.title} ({payload.exam.subjectName})
                              </td>
                            </tr>
                            <tr>
                              <td className="py-0.5 text-slate-600">Jadwal</td>
                              <td>:</td>
                              <td>
                                {student.sessionName || payload.session?.name || "Sesi"} •{" "}
                                {formatExamWindowLabel(schedStarts, schedEnds, payload.timeZone)}
                              </td>
                            </tr>
                          </>
                        )}
                        {(effectiveRoom || student.seatNumber) && (
                          <tr>
                            <td className="py-0.5 text-slate-600">Ruang/Kursi</td>
                            <td>:</td>
                            <td>
                              {[
                                effectiveRoom ? `Ruang ${effectiveRoom}` : null,
                                student.seatNumber ? `Kursi ${student.seatNumber}` : null,
                              ]
                                .filter(Boolean)
                                .join(" • ")}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Card Footer */}
                  <div className="mt-3 flex items-end justify-between gap-2 border-t border-dashed border-slate-200 pt-2">
                    <div className="flex h-16 w-12 shrink-0 items-center justify-center border border-dashed border-slate-400 text-center text-[9px] text-slate-500">
                      Pas Foto
                      <br />3 x 4
                    </div>
                    <div className="min-w-0 flex-1 text-[9.5px] text-slate-600">
                      <p className="truncate">Portal: {hostLabel}</p>
                      <p>Token dibagikan pengawas saat mulai.</p>
                    </div>
                    <div className="shrink-0 text-center text-[9.5px]">
                      <p>Panitia Ujian,</p>
                      <div className="mt-6 border-t border-dotted border-slate-500 px-2 pt-0.5 text-slate-600">
                        ( ...................... )
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function AttendanceSheetPreview({ payload }: { payload: PrintableDocumentPayload }) {
  const effectiveRoom = payload.roomLabel || payload.session?.roomName || "-";
  const subIdentity = [
    payload.school.address,
    payload.school.city,
    payload.school.npsn ? `NPSN: ${payload.school.npsn}` : null,
  ]
    .filter(Boolean)
    .join(" • ");

  return (
    <div className="mx-auto max-w-[210mm] rounded-xl border border-slate-200 bg-white p-6 shadow-sm print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
      {/* Official Kop */}
      <div className="flex items-center gap-4 border-b-2 border-blue-900 pb-3">
        <SchoolLogo
          logoUrl={payload.school.logoUrl}
          schoolName={payload.school.name}
          className="h-14 w-14 border-slate-300"
        />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-slate-950 uppercase">
            {payload.school.name}
          </h2>
          {subIdentity && <p className="text-xs text-slate-600">{subIdentity}</p>}
          <p className="mt-0.5 text-sm font-bold tracking-wide text-blue-900">
            {payload.exam
              ? "DAFTAR HADIR PESERTA UJIAN CBT"
              : "DAFTAR HADIR SISWA PER KELAS"}
          </p>
        </div>
      </div>

      {/* Metadata Summary */}
      <div className="my-4 grid gap-2 text-xs sm:grid-cols-2 print:grid-cols-2">
        <div className="space-y-1">
          {payload.exam ? (
            <>
              <p>
                <span className="font-semibold">Ujian / Mapel:</span> {payload.exam.title} (
                {payload.exam.subjectName})
              </p>
              <p>
                <span className="font-semibold">Sesi & Jadwal:</span>{" "}
                {payload.session?.name || "Semua Sesi"} •{" "}
                {formatExamWindowLabel(
                  payload.session?.startsAt || payload.exam.startsAt,
                  payload.session?.endsAt || payload.exam.endsAt,
                  payload.timeZone
                )}
              </p>
            </>
          ) : (
            <>
              <p>
                <span className="font-semibold">Kelas:</span>{" "}
                {payload.targetClass
                  ? `${payload.targetClass.name} (${payload.targetClass.code})`
                  : "Seluruh Kelas Aktif"}
              </p>
              <p>
                <span className="font-semibold">Dokumen:</span> Daftar Hadir Resmi Siswa
              </p>
            </>
          )}
        </div>
        <div className="space-y-1 sm:text-right print:text-right">
          <p>
            <span className="font-semibold">
              {payload.exam ? "Ruang Ujian:" : "Kode Sekolah:"}
            </span>{" "}
            {payload.exam ? effectiveRoom : payload.school.code}
          </p>
          <p>
            <span className="font-semibold">Jumlah Peserta:</span>{" "}
            {payload.participants.length} siswa
          </p>
        </div>
      </div>

      {/* Attendance Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse border border-slate-300 text-xs">
          <thead>
            <tr className="bg-blue-900 text-white">
              <th className="w-10 border border-slate-300 px-2 py-2 text-center">No</th>
              <th className="border border-slate-300 px-2 py-2 text-left">NIS / NISN</th>
              <th className="border border-slate-300 px-2 py-2 text-left">Nama Lengkap</th>
              <th className="border border-slate-300 px-2 py-2 text-left">Kelas</th>
              <th className="border border-slate-300 px-2 py-2 text-left">
                {payload.exam ? "Kursi / User" : "Username"}
              </th>
              <th className="w-44 border border-slate-300 px-2 py-2 text-center">
                Tanda Tangan
              </th>
              <th className="w-24 border border-slate-300 px-2 py-2 text-center">Ket.</th>
            </tr>
          </thead>
          <tbody>
            {payload.participants.map((p, idx) => {
              const no = idx + 1;
              const isOdd = no % 2 === 1;
              return (
                <tr key={`${p.studentId}-${p.sessionId || "cls"}`} className="odd:bg-white even:bg-slate-50/70">
                  <td className="border border-slate-300 px-2 py-2.5 text-center">{no}</td>
                  <td className="border border-slate-300 px-2 py-2.5 font-mono text-[11px]">
                    {p.nis}
                    {p.nisn ? (
                      <div className="text-[10px] text-slate-500">({p.nisn})</div>
                    ) : null}
                  </td>
                  <td className="border border-slate-300 px-2 py-2.5 font-medium">
                    {p.fullName}
                  </td>
                  <td className="border border-slate-300 px-2 py-2.5">{p.className}</td>
                  <td className="border border-slate-300 px-2 py-2.5 font-mono text-[11px]">
                    {p.seatNumber && <div>Kursi {p.seatNumber}</div>}
                    <div>{p.username}</div>
                  </td>
                  <td className="border border-slate-300 px-2 py-2.5 text-[11px] text-slate-600">
                    <div className={isOdd ? "text-left" : "pl-20 text-left"}>
                      {no}. ................
                    </div>
                  </td>
                  <td className="border border-slate-300 px-2 py-2.5 text-center text-[11px]">
                    {payload.includeLiveStatus ? p.attemptStatus || "-" : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Summary & Signature Block */}
      <div className="cbt-print-avoid-break mt-6 flex flex-wrap items-start justify-between gap-6 text-xs">
        <div className="w-72 rounded border border-slate-400 p-3">
          <p className="font-bold text-slate-900">Rekap Kehadiran & Berita Acara</p>
          <div className="mt-2 space-y-1 text-slate-700">
            <p>Terdaftar : {payload.participants.length} siswa</p>
            <p>Hadir : ................. siswa</p>
            <p>Tidak Hadir : ................. siswa</p>
            <p>Catatan : ....................................</p>
          </div>
        </div>

        <div className="min-w-56 text-slate-800">
          <p>
            {payload.school.city ? `${payload.school.city}, ` : ""}
            ............................
          </p>
          <p className="mt-1 font-medium">Pengawas Ruang,</p>
          <div className="mt-14 border-t border-dotted border-slate-500 pt-1">
            ( ........................................ )
            <p className="text-[11px] text-slate-500">NIP / Username: ...................</p>
          </div>
        </div>
      </div>
    </div>
  );
}
