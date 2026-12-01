"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BarChart3, Download, Loader2, Search } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { formatDateTimeID } from "@/lib/utils";
import type { ExamSummary } from "@/types/views";

export default function AdminExamResultsHubPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exams, setExams] = useState<ExamSummary[]>([]);
  const [search, setSearch] = useState("");

  const loadExams = useCallback(async () => {
    try {
      const res = await fetch("/api/exams");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = data.error || "Gagal memuat daftar ujian";
        setLoadError(message);
        toast.error(message);
        return;
      }
      setLoadError(null);
      setExams(data.exams || []);
    } catch {
      const message = "Koneksi gagal saat memuat daftar ujian.";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  const needle = search.trim().toLowerCase();
  const filteredExams = exams.filter((ex) => {
    if (!needle) return true;
    return `${ex.title} ${ex.subjects?.name || ""} ${ex.status}`
      .toLowerCase()
      .includes(needle);
  });

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Memuat daftar hasil ujian sekolah...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Hasil & Laporan Nilai Ujian</h1>
          <p className="text-sm text-slate-500">
            Lihat daftar nilai siswa, analisis butir soal, publikasikan nilai, dan unduh laporan
            format Excel (.xlsx), PDF, atau CSV.
          </p>
        </div>
        <Link href="/admin/exams">
          <Button variant="outline">Kontrol Ujian & Token</Button>
        </Link>
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <span>{loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void loadExams()}>
            Coba Lagi
          </Button>
        </div>
      )}

      <div className="relative max-w-md">
        <Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Cari nama ujian atau mata pelajaran..."
          className="pl-9"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Daftar Ujian Sekolah ({filteredExams.length})</CardTitle>
          <CardDescription>
            Pilih ujian untuk melihat detail nilai per siswa atau langsung klik tombol unduh.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {filteredExams.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">
              Belum ada ujian yang ditemukan.
            </p>
          ) : (
            filteredExams.map((ex) => (
              <div
                key={ex.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-900">{ex.title}</p>
                    <Badge variant={ex.status === "active" ? "success" : "primary"}>
                      {ex.status}
                    </Badge>
                    {ex.results_published && <Badge variant="success">Dipublikasikan</Badge>}
                    {ex.is_makeup && <Badge variant="warning">Susulan</Badge>}
                  </div>
                  <p className="text-xs text-slate-500">
                    {ex.subjects?.name || "-"} • {ex.total_questions} soal •{" "}
                    {formatDateTimeID(ex.starts_at)}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <a href={`/api/results/${ex.id}/export?format=xlsx`}>
                    <Button size="sm" variant="outline">
                      <Download className="h-3.5 w-3.5" /> Excel
                    </Button>
                  </a>
                  <a href={`/api/results/${ex.id}/export?format=pdf`}>
                    <Button size="sm" variant="outline">
                      <Download className="h-3.5 w-3.5" /> PDF
                    </Button>
                  </a>
                  <a href={`/api/results/${ex.id}/export?format=csv`}>
                    <Button size="sm" variant="outline">
                      <Download className="h-3.5 w-3.5" /> CSV
                    </Button>
                  </a>
                  <Link href={`/admin/results/${ex.id}`}>
                    <Button size="sm">
                      <BarChart3 className="h-3.5 w-3.5" /> Lihat Nilai & Analisis
                    </Button>
                  </Link>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
