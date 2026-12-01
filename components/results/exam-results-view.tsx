"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowLeft, BarChart3, CheckCircle2, Download, Loader2 } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { ExamSummary } from "@/types/views";

interface ExamResultRowView {
  id: string;
  auto_score: number;
  manual_score: number;
  percentage: number;
  is_passed: boolean;
  exam_attempts?: {
    status?: string;
    termination_reason?: string | null;
  } | null;
  students?: {
    nis?: string;
    classes?: { name?: string } | null;
    profiles?: { full_name?: string } | null;
  } | null;
}

interface ManualQueueItemView {
  id: string;
  max_score: number;
  awarded_score: number;
  grader_note: string | null;
  status: string;
  essay_answer?: string;
  questions?: { stem_plain?: string } | null;
  students?: { nis?: string; profiles?: { full_name?: string } | null } | null;
}

interface ItemAnalysisView {
  question_id: string;
  question_order: number;
  question_type: string;
  stem_plain: string;
  total_responses: number;
  correct_rate: number;
}

export function ExamResultsView({
  examId,
  backHref,
  backLabel = "Kembali",
}: {
  examId: string;
  backHref?: string;
  backLabel?: string;
}) {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exam, setExam] = useState<ExamSummary | null>(null);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [results, setResults] = useState<ExamResultRowView[]>([]);
  const [manualQueue, setManualQueue] = useState<ManualQueueItemView[]>([]);
  const [itemAnalysis, setItemAnalysis] = useState<ItemAnalysisView[]>([]);
  const [gradeInputs, setGradeInputs] = useState<
    Record<string, { score: string; note: string }>
  >({});
  const [savingGradeId, setSavingGradeId] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const loadResults = useCallback(async () => {
    try {
      const res = await fetch(`/api/results/${examId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || "Gagal memuat hasil ujian");
        return;
      }
      setErrorMsg(null);
      setExam(data.exam);
      setStats(data.stats || {});
      setResults(data.results || []);
      setManualQueue(data.manualQueue || []);
      setItemAnalysis(data.itemAnalysis || []);
    } catch {
      setErrorMsg("Koneksi gagal saat memuat hasil ujian.");
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    void loadResults();
  }, [loadResults]);

  const scoreDistributionData = useMemo(() => {
    const brackets = [
      { label: "0-49%", min: 0, max: 49.99, count: 0 },
      { label: "50-64%", min: 50, max: 64.99, count: 0 },
      { label: "65-74%", min: 65, max: 74.99, count: 0 },
      { label: "75-89%", min: 75, max: 89.99, count: 0 },
      { label: "90-100%", min: 90, max: 100, count: 0 },
    ];
    for (const row of results) {
      const pct = Number(row.percentage || 0);
      const target =
        brackets.find((b) => pct >= b.min && pct <= b.max) || brackets[brackets.length - 1];
      target.count += 1;
    }
    return brackets.map(({ label, count }) => ({ rentang: label, jumlah: count }));
  }, [results]);

  const itemChartData = useMemo(
    () =>
      itemAnalysis.slice(0, 20).map((it) => ({
        soal: `#${it.question_order}`,
        benarPct: Number(it.correct_rate || 0),
      })),
    [itemAnalysis]
  );

  async function handlePublishToggle(publish: boolean) {
    setPublishing(true);
    try {
      const res = await fetch(`/api/results/${examId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publish }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (publish && Number(data.pendingManualCount || 0) > 0) {
          toast.warning(
            `Hasil dipublikasikan, namun masih ada ${data.pendingManualCount} jawaban uraian yang belum dinilai manual.`
          );
        } else {
          toast.success(
            publish ? "Hasil ujian dipublikasikan ke siswa." : "Publikasi dibatalkan."
          );
        }
        await loadResults();
      } else {
        toast.error(data.error || "Gagal mengubah status publikasi hasil.");
      }
    } catch {
      toast.error("Koneksi gagal saat mengubah status publikasi.");
    } finally {
      setPublishing(false);
    }
  }

  function getEffectiveEntry(item: ManualQueueItemView): { score: string; note: string } {
    const edited = gradeInputs[item.id];
    return {
      score: edited?.score ?? String(item.awarded_score ?? 0),
      note: edited?.note ?? (item.grader_note || ""),
    };
  }

  async function handleSubmitManualGrade(item: ManualQueueItemView) {
    const entry = getEffectiveEntry(item);
    const parsedScore = Number(entry.score);
    if (entry.score.trim() === "" || Number.isNaN(parsedScore) || parsedScore < 0) {
      toast.error("Masukkan skor angka yang valid terlebih dahulu.");
      return;
    }
    setSavingGradeId(item.id);
    try {
      const res = await fetch("/api/results/manual-grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manualGradingId: item.id,
          awardedScore: parsedScore,
          graderNote: entry.note,
          reason: "Penilaian manual",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Gagal menyimpan nilai manual");
        return;
      }
      toast.success("Nilai manual tersimpan dan riwayat tercatat.");
      setGradeInputs((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      await loadResults();
    } catch {
      toast.error("Koneksi gagal saat menyimpan nilai manual.");
    } finally {
      setSavingGradeId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Memuat hasil & analisis ujian...
      </div>
    );
  }

  if (errorMsg) {
    return (
      <Card>
        <CardContent className="space-y-3 py-10 text-center">
          <p className="text-sm font-medium text-rose-700">{errorMsg}</p>
          {backHref && (
            <Link href={backHref}>
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-4 w-4" /> {backLabel}
              </Button>
            </Link>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          {backHref && (
            <Link
              href={backHref}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-800 hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> {backLabel}
            </Link>
          )}
          <h1 className="text-2xl font-bold text-slate-900">
            Hasil & Penilaian: {exam?.title}
          </h1>
          <p className="text-sm text-slate-500">
            Penilaian otomatis, antrean koreksi manual, analisis butir soal, publikasi, dan export.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <a href={`/api/results/${examId}/export?format=csv`}>
            <Button size="sm" variant="outline">
              <Download className="h-4 w-4" /> CSV
            </Button>
          </a>
          <a href={`/api/results/${examId}/export?format=xlsx`}>
            <Button size="sm" variant="outline">
              <Download className="h-4 w-4" /> Excel
            </Button>
          </a>
          <a href={`/api/results/${examId}/export?format=pdf`}>
            <Button size="sm" variant="outline">
              <Download className="h-4 w-4" /> PDF
            </Button>
          </a>
          <Button
            size="sm"
            disabled={publishing}
            variant={exam?.results_published ? "warning" : "success"}
            onClick={() => handlePublishToggle(!exam?.results_published)}
          >
            <CheckCircle2 className="h-4 w-4" />
            {publishing
              ? "Memproses..."
              : exam?.results_published
                ? "Batalkan Publikasi"
                : "Publikasikan Nilai"}
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500">Peserta Dinilai</p>
            <p className="text-2xl font-bold">{stats.participantCount || 0}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500">Lulus</p>
            <p className="text-2xl font-bold text-emerald-700">{stats.passedCount || 0}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500">Rata-rata</p>
            <p className="text-2xl font-bold text-blue-800">{stats.averagePercentage || 0}%</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500">Tertinggi</p>
            <p className="text-2xl font-bold">{stats.highestPercentage || 0}%</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500">Terendah</p>
            <p className="text-2xl font-bold">{stats.lowestPercentage || 0}%</p>
          </CardContent>
        </Card>
      </div>

      {/* Visual Score & Item Analytics Charts */}
      {(results.length > 0 || itemChartData.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-blue-700" />
                Distribusi Nilai Siswa
              </CardTitle>
              <CardDescription>Sebaran persentase nilai seluruh peserta.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={scoreDistributionData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="rentang" tick={{ fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12 }} width={32} />
                    <Tooltip />
                    <Bar dataKey="jumlah" name="Siswa" fill="#1e40af" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-emerald-700" />
                Tingkat Kebenaran Butir Soal (%)
              </CardTitle>
              <CardDescription>
                Persentase jawaban benar untuk maksimal 20 nomor pertama.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={itemChartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="soal" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} width={36} />
                    <Tooltip />
                    <Bar dataKey="benarPct" name="Benar (%)" fill="#059669" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Manual Grading Queue */}
      {manualQueue.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Penilaian Manual Soal Uraian ({manualQueue.length})</CardTitle>
            <CardDescription>
              Setiap perubahan nilai manual tercatat di riwayat penilaian.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {manualQueue.map((m) => {
              const entry = getEffectiveEntry(m);
              return (
                <div key={m.id} className="space-y-2 rounded-xl border border-slate-200 p-4 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {m.students?.profiles?.full_name} (NIS: {m.students?.nis})
                    </span>
                    <Badge variant={m.status === "graded" ? "success" : "warning"}>
                      {m.status === "graded" ? `Dinilai: ${m.awarded_score}/${m.max_score}` : "Belum Dinilai"}
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-500">Soal: {m.questions?.stem_plain}</p>
                  <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-800">
                    <strong>Jawaban Siswa:</strong> {m.essay_answer || "(Kosong)"}
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      type="number"
                      min={0}
                      max={m.max_score}
                      step={0.5}
                      aria-label={`Skor uraian ${m.students?.profiles?.full_name || "siswa"}`}
                      placeholder={`Skor (0 - ${m.max_score})`}
                      className="sm:w-40"
                      value={entry.score}
                      onChange={(e) => {
                        const nextScore = e.target.value;
                        setGradeInputs((prev) => ({
                          ...prev,
                          [m.id]: {
                            score: nextScore,
                            note: prev[m.id]?.note ?? (m.grader_note || ""),
                          },
                        }));
                      }}
                    />
                    <Textarea
                      rows={1}
                      aria-label={`Catatan penilaian ${m.students?.profiles?.full_name || "siswa"}`}
                      placeholder="Catatan penilaian..."
                      value={entry.note}
                      onChange={(e) => {
                        const nextNote = e.target.value;
                        setGradeInputs((prev) => ({
                          ...prev,
                          [m.id]: {
                            score: prev[m.id]?.score ?? String(m.awarded_score ?? 0),
                            note: nextNote,
                          },
                        }));
                      }}
                    />
                    <Button
                      type="button"
                      disabled={savingGradeId === m.id}
                      onClick={() => void handleSubmitManualGrade(m)}
                    >
                      {savingGradeId === m.id ? "Menyimpan..." : "Simpan Nilai"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Results Table */}
      <Card>
        <CardHeader>
          <CardTitle>Daftar Nilai Siswa ({results.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {results.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">
              Belum ada peserta yang menyelesaikan ujian ini.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b bg-slate-50 text-xs text-slate-600 uppercase">
                  <tr>
                    <th className="p-3">NIS</th>
                    <th className="p-3">Nama Siswa</th>
                    <th className="p-3">Kelas</th>
                    <th className="p-3">Auto / Manual</th>
                    <th className="p-3">Nilai (%)</th>
                    <th className="p-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {results.map((r) => (
                    <tr key={r.id}>
                      <td className="p-3 font-mono">{r.students?.nis}</td>
                      <td className="p-3 font-semibold">{r.students?.profiles?.full_name}</td>
                      <td className="p-3">{r.students?.classes?.name || "-"}</td>
                      <td className="p-3">
                        {r.auto_score} / {r.manual_score}
                      </td>
                      <td className="p-3 font-bold">{r.percentage}%</td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={r.is_passed ? "success" : "danger"}>
                            {r.is_passed ? "LULUS" : "BELUM LULUS"}
                          </Badge>
                          {r.exam_attempts?.status === "TERMINATED" && (
                            <Badge variant="warning">Dihentikan Pengawas</Badge>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Item Analysis */}
      <Card>
        <CardHeader>
          <CardTitle>Analisis Butir Soal</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-slate-50 text-slate-600 uppercase">
                <tr>
                  <th className="p-2.5">No</th>
                  <th className="p-2.5">Tipe</th>
                  <th className="p-2.5">Ringkasan Soal</th>
                  <th className="p-2.5">Respon</th>
                  <th className="p-2.5">Tingkat Benar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {itemAnalysis.map((it) => (
                  <tr key={it.question_id}>
                    <td className="p-2.5 font-bold">#{it.question_order}</td>
                    <td className="p-2.5">{it.question_type}</td>
                    <td className="max-w-md truncate p-2.5">{it.stem_plain}</td>
                    <td className="p-2.5">{it.total_responses}</td>
                    <td className="p-2.5 font-semibold">{it.correct_rate}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
