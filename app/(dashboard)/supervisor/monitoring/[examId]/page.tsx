"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  PauseCircle,
  PlayCircle,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  StopCircle,
  UserCheck,
  UserX,
} from "lucide-react";
import { toast } from "sonner";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { isSupabasePublicConfigured } from "@/lib/env";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, SelectNative, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AttemptStatusBadge, RiskLevelBadge } from "@/components/status-badge";
import { formatDateTimeID } from "@/lib/utils";
import type { SupervisorMonitoringParticipant } from "@/types/database";
import type { ExamSummary, MonitoringDetailView } from "@/types/views";

const ALL_STATUSES: Array<{ value: string; label: string }> = [
  { value: "ALL", label: "Semua Status" },
  { value: "PENDING_SUPERVISOR_APPROVAL", label: "Menunggu Persetujuan" },
  { value: "NEEDS_REVIEW", label: "Perlu Diperiksa" },
  { value: "WARNING", label: "Peringatan" },
  { value: "PAUSED", label: "Dijeda" },
  { value: "LOCKED", label: "Dikunci" },
  { value: "NORMAL", label: "Sedang Ujian" },
  { value: "RESUMED", label: "Dilanjutkan" },
  { value: "DISCONNECTED", label: "Terputus" },
  { value: "LOGGED_IN", label: "Sudah Login" },
  { value: "NOT_STARTED", label: "Belum Mulai" },
  { value: "SUBMITTED", label: "Selesai" },
  { value: "TERMINATED", label: "Dihentikan" },
];

type ActionType =
  | "WARNING_SENT"
  | "EXAM_PAUSED"
  | "RESUME_APPROVED"
  | "TIME_EXTENDED"
  | "EXAM_TERMINATED"
  | "MANUAL_FACE_APPROVED"
  | "MANUAL_FACE_REJECTED";

export default function SupervisorMonitoringRoomPage() {
  const { examId } = useParams<{ examId: string }>();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exam, setExam] = useState<ExamSummary | null>(null);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [participants, setParticipants] = useState<SupervisorMonitoringParticipant[]>([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 50,
    totalFiltered: 0,
    totalPages: 1,
  });

  // Student Detail Drawer / Modal
  const [selectedParticipant, setSelectedParticipant] =
    useState<SupervisorMonitoringParticipant | null>(null);
  const [detailData, setDetailData] = useState<MonitoringDetailView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Action Prompt Modal
  const [actionModal, setActionModal] = useState<{
    open: boolean;
    actionType: ActionType | null;
    title: string;
  }>({ open: false, actionType: null, title: "" });
  const [actionReason, setActionReason] = useState("");
  const [extraMinutes, setExtraMinutes] = useState(10);
  const [actionSubmitting, setActionSubmitting] = useState(false);

  const filterStateRef = useRef({
    statusFilter: "ALL",
    search: "",
    page: 1,
    pageSize: 50,
    selectedAttemptId: null as string | null,
  });
  filterStateRef.current = {
    statusFilter,
    search: debouncedSearch,
    page,
    pageSize,
    selectedAttemptId: selectedParticipant?.attempt_id ?? null,
  };
  const realtimeDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchMonitoring = useCallback(
    async (attemptIdForDetail?: string | null) => {
      try {
        const currentFilter = filterStateRef.current;
        const targetDetailAttemptId =
          attemptIdForDetail !== undefined
            ? attemptIdForDetail
            : currentFilter.selectedAttemptId;

        const qs = new URLSearchParams();
        if (currentFilter.statusFilter !== "ALL") qs.set("status", currentFilter.statusFilter);
        if (currentFilter.search.trim()) qs.set("q", currentFilter.search.trim());
        qs.set("page", String(currentFilter.page));
        qs.set("pageSize", String(currentFilter.pageSize));
        if (targetDetailAttemptId) qs.set("attemptId", targetDetailAttemptId);

        const res = await fetch(`/api/supervisor/monitoring/${examId}?${qs.toString()}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const message = data.error || "Gagal memuat data monitoring";
          setLoadError(message);
          toast.error(message);
          return;
        }
        setLoadError(null);
        setExam(data.exam);
        setSummary(data.summary || {});
        const nextParticipants: SupervisorMonitoringParticipant[] = data.participants || [];
        setParticipants(nextParticipants);
        if (data.pagination) {
          setPagination(data.pagination);
        } else {
          setPagination({
            page: 1,
            pageSize: nextParticipants.length || 50,
            totalFiltered: nextParticipants.length,
            totalPages: 1,
          });
        }
        setSelectedParticipant((prev) => {
          if (!prev) return null;
          return (
            nextParticipants.find((p) => p.student_id === prev.student_id) || prev
          );
        });
        if (targetDetailAttemptId && data.detail) {
          setDetailData(data.detail);
        }
      } catch {
        setLoadError("Koneksi gagal saat memuat pemantauan ujian.");
      } finally {
        setLoading(false);
      }
    },
    [examId]
  );

  useEffect(() => {
    void fetchMonitoring();
  }, [fetchMonitoring, statusFilter, debouncedSearch, page, pageSize]);

  // Selective Supabase Realtime subscription scoped ONLY to this exam_id (debounced against storms)
  useEffect(() => {
    const scheduleRealtimeRefresh = () => {
      if (realtimeDebounceTimerRef.current) {
        clearTimeout(realtimeDebounceTimerRef.current);
      }
      realtimeDebounceTimerRef.current = setTimeout(() => {
        realtimeDebounceTimerRef.current = null;
        void fetchMonitoring();
      }, 750);
    };

    const interval = setInterval(() => {
      void fetchMonitoring();
    }, 10_000);

    if (!isSupabasePublicConfigured()) {
      return () => {
        clearInterval(interval);
        if (realtimeDebounceTimerRef.current) clearTimeout(realtimeDebounceTimerRef.current);
      };
    }

    const supabase = createSupabaseBrowserClient();
    const channel = supabase
      .channel(`exam-monitor-${examId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "exam_attempts",
          filter: `exam_id=eq.${examId}`,
        },
        scheduleRealtimeRefresh
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "exam_security_events",
          filter: `exam_id=eq.${examId}`,
        },
        (payload: { new?: { risk_level?: string; event_type?: string } }) => {
          if (payload.new?.risk_level === "HIGH" || payload.new?.risk_level === "CRITICAL") {
            toast.warning(`Aktivitas keamanan terdeteksi: ${payload.new.event_type}`);
          }
          scheduleRealtimeRefresh();
        }
      )
      .subscribe();

    return () => {
      clearInterval(interval);
      if (realtimeDebounceTimerRef.current) clearTimeout(realtimeDebounceTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, [examId, fetchMonitoring]);

  async function openDetail(participant: SupervisorMonitoringParticipant) {
    setSelectedParticipant(participant);
    if (!participant.attempt_id) {
      setDetailData(null);
      return;
    }
    setDetailLoading(true);
    await fetchMonitoring(participant.attempt_id);
    setDetailLoading(false);
  }

  function promptAction(type: ActionType, title: string) {
    setActionReason("");
    setActionModal({ open: true, actionType: type, title });
  }

  async function submitAction(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedParticipant?.attempt_id || !actionModal.actionType) return;
    setActionSubmitting(true);
    try {
      const res = await fetch("/api/supervisor/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attemptId: selectedParticipant.attempt_id,
          actionType: actionModal.actionType,
          reason: actionReason,
          extraMinutes:
            actionModal.actionType === "TIME_EXTENDED" ? Number(extraMinutes) : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Tindakan gagal diproses.");
        return;
      }
      toast.success("Tindakan pengawas berhasil disimpan ke audit log.");
      setActionModal({ open: false, actionType: null, title: "" });
      await fetchMonitoring(selectedParticipant.attempt_id);
    } catch {
      toast.error("Koneksi bermasalah saat menyimpan tindakan.");
    } finally {
      setActionSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Memuat ruang pengawasan real-time...
      </div>
    );
  }

  if (loadError && !exam) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-rose-200 bg-rose-50 p-6 text-center text-sm text-rose-800">
        <p className="font-semibold">Akses Pemantauan Gagal</p>
        <p className="mt-1">{loadError}</p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => void fetchMonitoring()}>
          Coba Muat Ulang
        </Button>
      </div>
    );
  }

  const statTiles = [
    { label: "Terdaftar", val: summary.totalRegistered || 0, tone: "text-slate-900" },
    { label: "Sudah Login", val: summary.loggedIn || 0, tone: "text-blue-700" },
    { label: "Sedang Ujian", val: summary.inProgress || 0, tone: "text-emerald-700" },
    { label: "Selesai", val: summary.submitted || 0, tone: "text-indigo-700" },
    { label: "Terputus", val: summary.disconnected || 0, tone: "text-slate-600" },
    { label: "Peringatan", val: summary.warned || 0, tone: "text-amber-600" },
    { label: "Perlu Diperiksa", val: summary.needsReview || 0, tone: "text-orange-600" },
    { label: "Dijeda / Kunci", val: summary.paused || 0, tone: "text-purple-700" },
    { label: "Menunggu Persetujuan", val: summary.pendingApproval || 0, tone: "text-rose-700" },
    { label: "Sudah Dilanjutkan", val: summary.resumed || 0, tone: "text-teal-700" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Pemantauan Langsung: {exam?.title}
          </h1>
          <p className="text-sm text-slate-500">
            {exam?.subjects?.name} • {exam?.total_questions} soal • {exam?.duration_minutes} menit
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/supervisor/attendance/${examId}`}>
            <Button variant="outline">
              <Printer className="h-4 w-4" />
              Cetak Daftar Hadir
            </Button>
          </Link>
          <Button variant="outline" onClick={() => fetchMonitoring(selectedParticipant?.attempt_id)}>
            <RefreshCw className="h-4 w-4" />
            Muat Ulang
          </Button>
        </div>
      </div>

      {/* All 10 Live Monitoring Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {statTiles.map((tile) => (
          <Card key={tile.label}>
            <CardContent className="p-3.5">
              <p className="text-[11px] font-medium text-slate-500">{tile.label}</p>
              <p className={`mt-1 text-2xl font-bold ${tile.tone}`}>{tile.val}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filter & Search Bar */}
      <Card>
        <CardHeader className="pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle>
              Daftar Peserta Sesi ({pagination.totalFiltered || participants.length})
            </CardTitle>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative">
                <Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Cari nama, NIS, atau kelas..."
                  className="pl-9 sm:w-64"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <SelectNative
                value={statusFilter}
                onChange={(e) => {
                  setPage(1);
                  setStatusFilter(e.target.value);
                }}
                className="sm:w-56"
              >
                {ALL_STATUSES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </SelectNative>
              <SelectNative
                aria-label="Jumlah peserta per halaman"
                value={String(pageSize)}
                onChange={(e) => {
                  setPage(1);
                  setPageSize(Number(e.target.value));
                }}
                className="sm:w-32"
              >
                <option value="25">25 / hal</option>
                <option value="50">50 / hal</option>
                <option value="100">100 / hal</option>
              </SelectNative>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600 uppercase">
                <tr>
                  <th className="p-3">Peserta</th>
                  <th className="p-3">Sesi</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Risiko</th>
                  <th className="p-3">Progres</th>
                  <th className="p-3">Koneksi</th>
                  <th className="p-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {participants.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      Tidak ada peserta sesuai filter.
                    </td>
                  </tr>
                ) : (
                  participants.map((p) => (
                    <tr key={`${p.student_id}-${p.session_id}`} className="hover:bg-slate-50">
                      <td className="p-3">
                        <p className="font-semibold text-slate-900">{p.student_name}</p>
                        <p className="text-xs text-slate-500">
                          NIS: {p.nis} • {p.class_name}
                        </p>
                      </td>
                      <td className="p-3 text-xs text-slate-600">{p.session_name}</td>
                      <td className="p-3">
                        <AttemptStatusBadge status={p.status} />
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-1.5">
                          <RiskLevelBadge level={p.risk_level} />
                          <span className="text-xs text-slate-500">({p.violation_count})</span>
                        </div>
                      </td>
                      <td className="p-3 text-xs text-slate-700">
                        {p.answered_count}/{p.total_questions} terjawab
                      </td>
                      <td className="p-3">
                        <Badge variant={p.connection_status === "online" ? "success" : "default"}>
                          {p.connection_status}
                        </Badge>
                      </td>
                      <td className="p-3 text-right">
                        <Button size="sm" variant="outline" onClick={() => openDetail(p)}>
                          <Eye className="h-3.5 w-3.5" />
                          Lihat Detail
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {pagination.totalPages > 1 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span>
                Halaman <strong>{pagination.page}</strong> dari{" "}
                <strong>{pagination.totalPages}</strong> ({pagination.totalFiltered} peserta
                sesuai filter)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Sebelumnya
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                >
                  Berikutnya
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Detail & 6 Supervisor Actions Modal */}
      <Dialog
        open={Boolean(selectedParticipant)}
        onOpenChange={(open) => !open && setSelectedParticipant(null)}
      >
        <DialogContent className="max-w-3xl">
          {selectedParticipant && (
            <>
              <DialogHeader>
                <DialogTitle>Detail Peserta & Tindakan Pengawas</DialogTitle>
                <DialogDescription>
                  {selectedParticipant.student_name} (NIS: {selectedParticipant.nis}) •{" "}
                  {selectedParticipant.session_name}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-xs sm:grid-cols-4">
                  <div>
                    <p className="text-slate-500">Status Saat Ini</p>
                    <div className="mt-1">
                      <AttemptStatusBadge status={selectedParticipant.status} />
                    </div>
                  </div>
                  <div>
                    <p className="text-slate-500">Tingkat Risiko</p>
                    <div className="mt-1">
                      <RiskLevelBadge level={selectedParticipant.risk_level} />
                    </div>
                  </div>
                  <div>
                    <p className="text-slate-500">Mulai Ujian</p>
                    <p className="mt-1 font-semibold">
                      {formatDateTimeID(selectedParticipant.started_at)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Simpan Terakhir</p>
                    <p className="mt-1 font-semibold">
                      {formatDateTimeID(selectedParticipant.last_saved_at)}
                    </p>
                  </div>
                </div>

                {/* Supervisor Actions & Face Snapshot Review */}
                {selectedParticipant.attempt_id ? (
                  (() => {
                    const isTerminal = ["NOT_STARTED", "SUBMITTED", "TERMINATED"].includes(
                      selectedParticipant.status
                    );
                    const isAlreadyPaused = [
                      "PAUSED",
                      "LOCKED",
                      "PENDING_SUPERVISOR_APPROVAL",
                    ].includes(selectedParticipant.status);
                    const canResumeAction =
                      isAlreadyPaused || selectedParticipant.status === "DISCONNECTED";
                    const hasManualFacePending =
                      selectedParticipant.face_verification_status === "manual_pending";

                    return (
                      <div className="flex flex-wrap gap-2 rounded-xl border border-slate-200 p-3">
                        <Button
                          size="sm"
                          variant="warning"
                          disabled={isTerminal}
                          onClick={() =>
                            promptAction("WARNING_SENT", "Berikan Peringatan ke Siswa")
                          }
                        >
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Berikan Peringatan
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isTerminal || isAlreadyPaused}
                          onClick={() => promptAction("EXAM_PAUSED", "Jeda Ujian Siswa")}
                        >
                          <PauseCircle className="h-3.5 w-3.5" />
                          Jeda Ujian
                        </Button>
                        <Button
                          size="sm"
                          variant="success"
                          disabled={isTerminal || !canResumeAction}
                          onClick={() =>
                            promptAction(
                              "RESUME_APPROVED",
                              "Izinkan Melanjutkan Ujian (Attempt Sama)"
                            )
                          }
                        >
                          <PlayCircle className="h-3.5 w-3.5" />
                          Izinkan Lanjutkan
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isTerminal}
                          onClick={() =>
                            promptAction("TIME_EXTENDED", "Tambah Waktu Ujian Siswa")
                          }
                        >
                          <Clock className="h-3.5 w-3.5" />
                          Tambah Waktu
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={isTerminal}
                          onClick={() =>
                            promptAction("EXAM_TERMINATED", "Akhiri Ujian Siswa")
                          }
                        >
                          <StopCircle className="h-3.5 w-3.5" />
                          Akhiri Ujian
                        </Button>

                        {hasManualFacePending && (
                          <>
                            <Button
                              size="sm"
                              variant="default"
                              onClick={() =>
                                promptAction(
                                  "MANUAL_FACE_APPROVED",
                                  "Setujui Verifikasi Identitas Manual"
                                )
                              }
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              Setujui Foto Manual
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() =>
                                promptAction(
                                  "MANUAL_FACE_REJECTED",
                                  "Tolak Verifikasi Identitas Manual"
                                )
                              }
                            >
                              <UserX className="h-3.5 w-3.5" />
                              Tolak Foto Manual
                            </Button>
                          </>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <p className="text-xs text-slate-500">
                    Peserta belum memulai attempt ujian.
                  </p>
                )}

                {detailLoading ? (
                  <div className="py-6 text-center text-xs text-slate-500">
                    Memuat riwayat aktivitas keamanan...
                  </div>
                ) : detailData ? (
                  <div className="space-y-4">
                    {(detailData.faceRecords || []).length > 0 && (
                      <div className="space-y-2">
                        <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-700 uppercase">
                          <Camera className="h-3.5 w-3.5 text-blue-700" />
                          Snapshot Verifikasi Identitas ({detailData.faceRecords.length})
                        </h4>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {detailData.faceRecords.map((rec) => (
                            <div
                              key={rec.id}
                              className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs"
                            >
                              {rec.snapshot_signed_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={rec.snapshot_signed_url}
                                  alt="Snapshot verifikasi wajah peserta"
                                  className="h-20 w-24 shrink-0 rounded-md border border-slate-200 object-cover"
                                />
                              ) : (
                                <div className="flex h-20 w-24 shrink-0 items-center justify-center rounded-md border border-dashed border-slate-300 bg-white text-[11px] text-slate-400">
                                  Tidak ada foto
                                </div>
                              )}
                              <div className="min-w-0 space-y-1">
                                <Badge
                                  variant={
                                    rec.status === "verified" || rec.status === "manual_approved"
                                      ? "success"
                                      : rec.status === "rejected" || rec.status === "failed"
                                        ? "danger"
                                        : "warning"
                                  }
                                >
                                  {rec.status}
                                </Badge>
                                {rec.quality_score !== null && (
                                  <p className="text-slate-600">
                                    Skor Kualitas: <strong>{rec.quality_score}</strong>
                                  </p>
                                )}
                                {rec.verification_note && (
                                  <p className="text-slate-600">{rec.verification_note}</p>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-700 uppercase">
                        <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                        Riwayat Aktivitas Keamanan ({detailData.securityEvents?.length || 0})
                      </h4>
                      <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2.5 text-xs">
                        {(detailData.securityEvents || []).length === 0 ? (
                          <p className="text-slate-400">Tidak ada kejadian keamanan.</p>
                        ) : (
                          detailData.securityEvents.map((ev) => (
                            <div key={ev.id} className="rounded-md bg-slate-50 p-2">
                              <div className="flex items-center justify-between font-semibold">
                                <span>{ev.event_type}</span>
                                <RiskLevelBadge level={ev.risk_level} />
                              </div>
                              <p className="mt-0.5 text-slate-500">
                                {formatDateTimeID(ev.server_timestamp)}
                                {ev.duration_seconds > 0 ? ` • Durasi ${ev.duration_seconds}s` : ""}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-700 uppercase">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Riwayat Tindakan Pengawas ({detailData.supervisorActions?.length || 0})
                      </h4>
                      <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2.5 text-xs">
                        {(detailData.supervisorActions || []).length === 0 ? (
                          <p className="text-slate-400">Belum ada tindakan pengawas.</p>
                        ) : (
                          detailData.supervisorActions.map((act) => (
                            <div key={act.id} className="rounded-md bg-slate-50 p-2">
                              <div className="flex items-center justify-between font-semibold">
                                <span>{act.action_type}</span>
                                <span className="text-[11px] text-slate-500">
                                  {act.status_before} → {act.status_after}
                                </span>
                              </div>
                              <p className="mt-0.5 text-slate-700">Alasan: {act.reason}</p>
                              <p className="text-[11px] text-slate-400">
                                Oleh: {act.profiles?.full_name || "Pengawas"} •{" "}
                                {formatDateTimeID(act.server_timestamp)}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Action Confirmation Modal with Mandatory Reason */}
      <Dialog
        open={actionModal.open}
        onOpenChange={(open) => !open && setActionModal({ open: false, actionType: null, title: "" })}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{actionModal.title}</DialogTitle>
            <DialogDescription>
              Setiap tindakan pengawas tercatat permanen dalam audit log bersama identitas
              dan alasan Anda.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitAction} className="space-y-4">
            {actionModal.actionType === "TIME_EXTENDED" && (
              <div className="space-y-1.5">
                <Label htmlFor="supExtraMinutes">Tambahan Waktu (Menit)</Label>
                <Input
                  id="supExtraMinutes"
                  type="number"
                  min={1}
                  max={120}
                  required
                  value={extraMinutes}
                  onChange={(e) => setExtraMinutes(Number(e.target.value))}
                />
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="supActionReason">Alasan Tindakan (Wajib)</Label>
              <Textarea
                id="supActionReason"
                required
                minLength={3}
                placeholder="Contoh: Siswa mengalami kendala jaringan saat ujian dan telah diverifikasi di ruangan."
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setActionModal({ open: false, actionType: null, title: "" })}
              >
                Batal
              </Button>
              <Button type="submit" disabled={actionSubmitting}>
                {actionSubmitting ? "Memproses..." : "Simpan & Eksekusi"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
