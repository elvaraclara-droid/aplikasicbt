"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BarChart3, Loader2, Plus, Printer, Users } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, SelectNative } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { DeleteExamButton } from "@/components/exams/delete-exam-button";
import { pickRandomSubset } from "@/lib/exams/question-selection";
import {
  formatDateTimeID,
  toLocalDateInputValue,
  toLocalDateTimeInputValue,
} from "@/lib/utils";
import type {
  ClassRef,
  ExamSessionSummary,
  ExamSummary,
  QuestionBankView,
  QuestionView,
  SubjectRef,
  SupervisorListRow,
} from "@/types/views";

export default function TeacherExamsPage() {
  const [loading, setLoading] = useState(true);
  const [exams, setExams] = useState<ExamSummary[]>([]);
  const [subjects, setSubjects] = useState<SubjectRef[]>([]);
  const [classes, setClasses] = useState<ClassRef[]>([]);
  const [supervisors, setSupervisors] = useState<SupervisorListRow[]>([]);
  const [banks, setBanks] = useState<QuestionBankView[]>([]);
  const [questions, setQuestions] = useState<QuestionView[]>([]);

  // Create exam state
  const [title, setTitle] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [classId, setClassId] = useState("");
  const [examDate, setExamDate] = useState(() => toLocalDateInputValue());
  const [startsAt, setStartsAt] = useState(() => toLocalDateTimeInputValue());
  const [endsAt, setEndsAt] = useState(() =>
    toLocalDateTimeInputValue(new Date(Date.now() + 3 * 3600_000))
  );
  const [durationMinutes, setDurationMinutes] = useState(90);
  const [sessionCount, setSessionCount] = useState(1);
  const [maxPerSession, setMaxPerSession] = useState(100);
  const [faceVerificationEnabled, setFaceVerificationEnabled] = useState(false); // DEFAULT OFF
  const [isMakeup, setIsMakeup] = useState(false);
  const [parentExamId, setParentExamId] = useState("");
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [filterSubjectId, setFilterSubjectId] = useState("");
  const [filterBankId, setFilterBankId] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [quickPickCount, setQuickPickCount] = useState("30");
  const [studentQuestionCount, setStudentQuestionCount] = useState("");

  const [creatingExam, setCreatingExam] = useState(false);

  // Assignment panel
  const [assignExamId, setAssignExamId] = useState("");
  const [assignSessionId, setAssignSessionId] = useState("");
  const [assignClassId, setAssignClassId] = useState("");
  const [assignSupervisorId, setAssignSupervisorId] = useState("");
  const [assignSessionsList, setAssignSessionsList] = useState<ExamSessionSummary[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [eRes, aRes, qRes, bRes, uRes] = await Promise.all([
        fetch("/api/exams"),
        fetch("/api/admin/academic"),
        fetch("/api/questions"),
        fetch("/api/questions/banks"),
        fetch("/api/admin/users?role=supervisor"),
      ]);
      const [eData, aData, qData, bData, uData] = await Promise.all([
        eRes.json().catch(() => ({})),
        aRes.json().catch(() => ({})),
        qRes.json().catch(() => ({})),
        bRes.json().catch(() => ({})),
        uRes.json().catch(() => ({})),
      ]);
      const nextExams: ExamSummary[] = eData.exams || [];
      const nextSubjects: SubjectRef[] = aData.subjects || [];
      const nextClasses: ClassRef[] = aData.classes || [];
      const nextSupervisors: SupervisorListRow[] = uData.supervisors || [];

      setExams(nextExams);
      setSubjects(nextSubjects);
      setClasses(nextClasses);
      setQuestions(qData.questions || []);
      setBanks(bData.banks || []);
      setSupervisors(nextSupervisors);

      if (nextSubjects.length > 0 && nextSubjects[0].id) {
        setSubjectId((prev) => prev || nextSubjects[0].id || "");
      }
      if (nextExams.length > 0) {
        setAssignExamId((prev) => {
          if (prev) return prev;
          setAssignSessionsList(nextExams[0].exam_sessions || []);
          setAssignSessionId(nextExams[0].exam_sessions?.[0]?.id || "");
          return nextExams[0].id;
        });
      }
      if (nextClasses.length > 0 && nextClasses[0].id) {
        setAssignClassId((prev) => prev || nextClasses[0].id || "");
      }
      if (nextSupervisors.length > 0) {
        setAssignSupervisorId((prev) => prev || nextSupervisors[0].id);
      }
    } catch {
      toast.error("Gagal memuat data ujian dan referensi bank soal.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleCreateExam(e: React.FormEvent) {
    e.preventDefault();
    if (selectedQuestionIds.length === 0) {
      toast.error("Pilih minimal 1 soal dari bank soal.");
      return;
    }

    const parsedQuestionCount = studentQuestionCount.trim()
      ? Number(studentQuestionCount.trim())
      : null;
    if (
      parsedQuestionCount !== null &&
      (!Number.isInteger(parsedQuestionCount) ||
        parsedQuestionCount < 1 ||
        parsedQuestionCount > selectedQuestionIds.length)
    ) {
      toast.error(
        `Jumlah soal tampil per siswa harus antara 1 sampai ${selectedQuestionIds.length}.`
      );
      return;
    }

    const startIso = new Date(startsAt).toISOString();
    const endIso = new Date(endsAt).toISOString();
    const sessions = Array.from({ length: sessionCount }).map((_, idx) => ({
      session_number: idx + 1,
      name: `Sesi ${idx + 1}`,
      max_participants: Number(maxPerSession),
      starts_at: startIso,
      ends_at: endIso,
    }));

    setCreatingExam(true);
    try {
      const res = await fetch("/api/exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          subject_id: subjectId,
          class_id: classId || null,
          exam_date: examDate,
          starts_at: startIso,
          ends_at: endIso,
          duration_minutes: Number(durationMinutes),
          is_makeup: isMakeup,
          parent_exam_id: isMakeup && parentExamId ? parentExamId : null,
          face_verification_enabled: faceVerificationEnabled,
          question_ids: selectedQuestionIds,
          question_count: parsedQuestionCount,
          sessions,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Gagal membuat ujian");
        return;
      }
      toast.success("Ujian berhasil dibuat dan dijadwalkan.");
      setTitle("");
      setSelectedQuestionIds([]);
      setStudentQuestionCount("");
      await loadAll();
    } catch {
      toast.error("Koneksi bermasalah saat menyimpan jadwal ujian.");
    } finally {
      setCreatingExam(false);
    }
  }

  const filteredQuestions = questions.filter((q) => {
    if (filterSubjectId && q.subject_id !== filterSubjectId) return false;
    if (filterBankId && q.bank_id !== filterBankId) return false;
    if (filterSearch.trim()) {
      const needle = filterSearch.trim().toLowerCase();
      const hay = `${q.stem_plain || ""} ${q.subjects?.name || ""} ${q.question_banks?.title || ""}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const filteredBanks = filterSubjectId
    ? banks.filter((b) => b.subject_id === filterSubjectId)
    : banks;

  function handleQuickRandomPick() {
    if (filteredQuestions.length === 0) {
      toast.error("Tidak ada soal sesuai filter untuk dipilih.");
      return;
    }
    const target = Number(quickPickCount);
    if (!Number.isInteger(target) || target < 1) {
      toast.error("Masukkan jumlah soal acak minimal 1.");
      return;
    }
    const capped = Math.min(target, filteredQuestions.length);
    const picked = pickRandomSubset(filteredQuestions, capped).map((q) => q.id);
    setSelectedQuestionIds(picked);
    toast.success(`${picked.length} soal acak dipilih dari ${filteredQuestions.length} soal.`);
  }

  async function handleEnrollClass() {
    if (!assignExamId || !assignSessionId || !assignClassId) return;
    const res = await fetch(`/api/exams/${assignExamId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "enroll_class",
        session_id: assignSessionId,
        class_id: assignClassId,
      }),
    });
    const data = await res.json();
    if (!res.ok) toast.error(data.error || "Gagal mendaftarkan peserta");
    else toast.success(`${data.enrolledCount} siswa didaftarkan ke sesi.`);
  }

  async function handleAssignSupervisor() {
    if (!assignExamId || !assignSupervisorId) return;
    const res = await fetch(`/api/exams/${assignExamId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "assign_supervisor",
        session_id: assignSessionId || null,
        supervisor_id: assignSupervisorId,
      }),
    });
    const data = await res.json();
    if (!res.ok) toast.error(data.error || "Gagal menugaskan pengawas");
    else toast.success("Pengawas berhasil ditugaskan ke ujian.");
  }

  function handleExamDeleted(deletedId: string) {
    const remaining = exams.filter((item) => item.id !== deletedId);
    setExams(remaining);
    if (assignExamId === deletedId) {
      const nextExam = remaining[0];
      setAssignExamId(nextExam?.id || "");
      setAssignSessionsList(nextExam?.exam_sessions || []);
      setAssignSessionId(nextExam?.exam_sessions?.[0]?.id || "");
    }
    loadAll();
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Memuat manajemen ujian...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Pembuatan & Pengaturan Ujian</h1>
        <p className="text-sm text-slate-500">
          Atur jadwal, sesi (single/multi-sesi), soal, ujian susulan, verifikasi wajah
          opsional (default OFF), peserta, dan pengawas.
        </p>
      </div>

      {/* Create Exam Form */}
      <Card>
        <CardHeader>
          <CardTitle>Buat Ujian Baru</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateExam} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1 sm:col-span-2">
                <Label>Nama Ujian</Label>
                <Input
                  required
                  placeholder="Contoh: Penilaian Akhir Semester Matematika X"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>Mata Pelajaran</Label>
                <SelectNative value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SelectNative>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1">
                <Label>Tanggal</Label>
                <Input type="date" value={examDate} onChange={(e) => setExamDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Mulai</Label>
                <Input
                  type="datetime-local"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>Selesai</Label>
                <Input
                  type="datetime-local"
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>Durasi (menit)</Label>
                <Input
                  type="number"
                  min={5}
                  max={600}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1">
                <Label>Jumlah Sesi (Multi-Sesi)</Label>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={sessionCount}
                  onChange={(e) => setSessionCount(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Kapasitas / Sesi</Label>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={maxPerSession}
                  onChange={(e) => setMaxPerSession(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Kelas Target (Opsional)</Label>
                <SelectNative value={classId} onChange={(e) => setClassId(e.target.value)}>
                  <option value="">Semua Kelas</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </SelectNative>
              </div>
              <div className="flex flex-col justify-end gap-2 text-xs">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={faceVerificationEnabled}
                    onChange={(e) => setFaceVerificationEnabled(e.target.checked)}
                  />
                  Verifikasi Wajah (Default OFF)
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={isMakeup}
                    onChange={(e) => setIsMakeup(e.target.checked)}
                  />
                  Tandai sebagai Ujian Susulan
                </label>
              </div>
            </div>

            {isMakeup && (
              <div className="space-y-1">
                <Label>Terhubung ke Ujian Utama</Label>
                <SelectNative
                  value={parentExamId}
                  onChange={(e) => setParentExamId(e.target.value)}
                >
                  <option value="">-- Pilih Ujian Utama --</option>
                  {exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.title}
                    </option>
                  ))}
                </SelectNative>
              </div>
            )}

            {/* Question Picker */}
            <div className="space-y-3 rounded-xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>
                  Pilih Soal ({selectedQuestionIds.length} dipilih dari {filteredQuestions.length}{" "}
                  tampil)
                </Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={Math.max(filteredQuestions.length, 1)}
                    className="h-8 w-20 text-xs"
                    value={quickPickCount}
                    onChange={(e) => setQuickPickCount(e.target.value)}
                    aria-label="Jumlah soal acak"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleQuickRandomPick}
                  >
                    Pilih Acak ({Math.min(Number(quickPickCount) || 0, filteredQuestions.length)})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setSelectedQuestionIds((prev) => [
                        ...new Set([...prev, ...filteredQuestions.map((q) => q.id)]),
                      ])
                    }
                  >
                    Pilih Semua ({filteredQuestions.length})
                  </Button>
                  {selectedQuestionIds.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelectedQuestionIds([])}
                    >
                      Reset
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <SelectNative
                  value={filterSubjectId}
                  onChange={(e) => {
                    setFilterSubjectId(e.target.value);
                    setFilterBankId("");
                  }}
                >
                  <option value="">Semua Mata Pelajaran</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SelectNative>
                <SelectNative
                  value={filterBankId}
                  onChange={(e) => setFilterBankId(e.target.value)}
                >
                  <option value="">Semua Bank Soal</option>
                  {filteredBanks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </SelectNative>
                <Input
                  placeholder="Cari teks soal..."
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                />
              </div>

              <div className="max-h-52 space-y-1.5 overflow-y-auto text-xs">
                {filteredQuestions.length === 0 ? (
                  <p className="py-4 text-center text-slate-500">
                    Tidak ada soal pada filter ini.
                  </p>
                ) : (
                  filteredQuestions.map((q) => {
                    const checked = selectedQuestionIds.includes(q.id);
                    return (
                      <label
                        key={q.id}
                        className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-100 p-2 hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedQuestionIds((prev) => [...prev, q.id]);
                            } else {
                              setSelectedQuestionIds((prev) =>
                                prev.filter((id) => id !== q.id)
                              );
                            }
                          }}
                        />
                        <Badge variant="default">{q.question_type}</Badge>
                        {q.subjects?.name && (
                          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {q.subjects.name}
                          </span>
                        )}
                        <span className="truncate">{q.stem_plain || "Soal"}</span>
                      </label>
                    );
                  })
                )}
              </div>

              <div className="rounded-lg border border-blue-100 bg-blue-50/70 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <Label htmlFor="student-question-count" className="text-xs text-slate-800">
                      Jumlah Soal Tampil per Siswa (Opsional — Mode Pool Acak)
                    </Label>
                    <p className="text-[11px] text-slate-600">
                      Misal: pilih 50 soal lalu isi 30 agar setiap siswa mendapat 30 soal acak
                      berbeda. Kosongkan untuk menampilkan seluruh soal terpilih.
                    </p>
                  </div>
                  <Input
                    id="student-question-count"
                    type="number"
                    min={1}
                    max={Math.max(selectedQuestionIds.length, 1)}
                    className="h-8 w-36 bg-white text-xs"
                    placeholder={`Semua (${selectedQuestionIds.length})`}
                    value={studentQuestionCount}
                    onChange={(e) => setStudentQuestionCount(e.target.value)}
                  />
                </div>
                {selectedQuestionIds.length > 0 && (
                  <p className="mt-2 font-medium text-blue-900">
                    {studentQuestionCount.trim() &&
                    Number(studentQuestionCount) >= 1 &&
                    Number(studentQuestionCount) < selectedQuestionIds.length
                      ? `Mode Pool Aktif: Bank berisi ${selectedQuestionIds.length} soal — setiap siswa mengerjakan ${Number(studentQuestionCount)} soal acak berbeda & dinilai dari ${Number(studentQuestionCount)} soal tersebut.`
                      : `Setiap siswa mengerjakan ${selectedQuestionIds.length} soal yang sama (urutan soal diacak per siswa).`}
                  </p>
                )}
              </div>
            </div>

            <Button type="submit" disabled={creatingExam}>
              <Plus className="h-4 w-4" />{" "}
              {creatingExam ? "Menyimpan..." : "Simpan & Jadwalkan Ujian"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Enroll Class & Assign Supervisor */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-blue-800" />
            Penugasan Peserta & Pengawas Sesi
          </CardTitle>
          <CardDescription>
            Daftarkan seluruh siswa kelas ke sesi tertentu dan tugaskan pengawas ruangan.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Ujian</Label>
            <SelectNative
              value={assignExamId}
              onChange={(e) => {
                const ex = exams.find((x) => x.id === e.target.value);
                setAssignExamId(e.target.value);
                setAssignSessionsList(ex?.exam_sessions || []);
                setAssignSessionId(ex?.exam_sessions?.[0]?.id || "");
              }}
            >
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.title}
                </option>
              ))}
            </SelectNative>
          </div>
          <div className="space-y-2">
            <Label>Sesi</Label>
            <SelectNative
              value={assignSessionId}
              onChange={(e) => setAssignSessionId(e.target.value)}
            >
              {assignSessionsList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SelectNative>
          </div>
          <div className="flex gap-2">
            <SelectNative
              value={assignClassId}
              onChange={(e) => setAssignClassId(e.target.value)}
            >
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectNative>
            <Button type="button" variant="outline" onClick={handleEnrollClass}>
              Daftarkan Kelas
            </Button>
          </div>
          <div className="flex gap-2">
            <SelectNative
              value={assignSupervisorId}
              onChange={(e) => setAssignSupervisorId(e.target.value)}
            >
              {supervisors.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.full_name} (@{sup.username})
                </option>
              ))}
            </SelectNative>
            <Button type="button" variant="outline" onClick={handleAssignSupervisor}>
              Tugaskan Pengawas
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Exams List */}
      <Card>
        <CardHeader>
          <CardTitle>Daftar Ujian ({exams.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {exams.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              Belum ada ujian yang dibuat.
            </p>
          ) : (
            exams.map((ex) => (
              <div
                key={ex.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 text-sm"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-900">{ex.title}</p>
                    <Badge variant={ex.status === "active" ? "success" : "primary"}>
                      {ex.status}
                    </Badge>
                    {ex.is_makeup && <Badge variant="warning">Susulan</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {ex.subjects?.name} • {ex.total_questions} soal tampil •{" "}
                    {ex.exam_sessions?.length || 1} sesi • {formatDateTimeID(ex.starts_at)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link href={`/teacher/documents?examId=${ex.id}`}>
                    <Button size="sm" variant="outline">
                      <Printer className="h-3.5 w-3.5" /> Kartu & Absen
                    </Button>
                  </Link>
                  <Link href={`/teacher/results/${ex.id}`}>
                    <Button size="sm" variant="outline">
                      <BarChart3 className="h-3.5 w-3.5" /> Hasil & Penilaian
                    </Button>
                  </Link>
                  <DeleteExamButton
                    examId={ex.id}
                    examTitle={ex.title}
                    examStatus={ex.status}
                    onDeleted={handleExamDeleted}
                  />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
