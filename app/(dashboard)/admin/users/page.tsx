"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Plus,
  Printer,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, SelectNative } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { sanitizeCsvCell } from "@/lib/security/csv";
import type {
  ClassRef,
  StudentListRow,
  SubjectRef,
  SupervisorListRow,
  TeacherListRow,
} from "@/types/views";

interface ImportResultSummary {
  createdCount: number;
  skippedCount: number;
  autoCreatedClasses?: string[];
  created: Array<{
    role: "student" | "teacher" | "supervisor";
    username: string;
    full_name: string;
    nis?: string;
    nip?: string;
    class_name?: string;
    temporaryPassword: string;
    passwordSource: "excel" | "auto";
    mustChangePassword: boolean;
  }>;
  skipped: Array<{
    rowNumber: number;
    username: string;
    reason: string;
  }>;
}

interface DeleteDialogState {
  profileIds: string[];
  label: string;
  requiresForce: boolean;
  attemptsCount: number;
  studentsWithHistoryCount: number;
  errorMessage?: string;
}

const IMPORT_ROLE_LABELS: Record<"student" | "teacher" | "supervisor", string> = {
  student: "Siswa",
  teacher: "Guru",
  supervisor: "Pengawas",
};

function sanitizeCsvField(val: string): string {
  return sanitizeCsvCell(val);
}

export default function SchoolUsersManagementPage() {
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [students, setStudents] = useState<StudentListRow[]>([]);
  const [teachers, setTeachers] = useState<TeacherListRow[]>([]);
  const [supervisors, setSupervisors] = useState<SupervisorListRow[]>([]);
  const [classes, setClasses] = useState<ClassRef[]>([]);
  const [subjects, setSubjects] = useState<SubjectRef[]>([]);

  // Create user form
  const [role, setRole] = useState<"student" | "teacher" | "supervisor">("student");
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [nis, setNis] = useState("");
  const [classId, setClassId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [tempPasswordAlert, setTempPasswordAlert] = useState<string | null>(null);

  // Import state
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const [importSummary, setImportSummary] = useState<ImportResultSummary | null>(null);

  // Student deletion & selection state
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const loadAcademicRefs = useCallback(async () => {
    try {
      const aRes = await fetch("/api/admin/academic");
      const aData = await aRes.json().catch(() => ({}));
      if (aRes.ok) {
        setClasses(aData.classes || []);
        setSubjects(aData.subjects || []);
      }
    } catch {
      // Handled when loading users
    }
  }, []);

  const loadUsers = useCallback(async () => {
    try {
      const qs = debouncedSearch.trim()
        ? `?q=${encodeURIComponent(debouncedSearch.trim())}`
        : "";
      const uRes = await fetch(`/api/admin/users${qs}`);
      const uData = await uRes.json().catch(() => ({}));
      if (!uRes.ok) {
        toast.error(uData.error || "Gagal memuat data pengguna");
        return;
      }
      const nextStudents: StudentListRow[] = uData.students || [];
      setStudents(nextStudents);
      setTeachers(uData.teachers || []);
      setSupervisors(uData.supervisors || []);
      const validIds = new Set(
        nextStudents.map((s) => s.profiles?.id).filter((id): id is string => Boolean(id))
      );
      setSelectedStudentIds((prev) => prev.filter((id) => validIds.has(id)));
    } catch {
      toast.error("Koneksi gagal saat memuat daftar pengguna.");
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch]);

  useEffect(() => {
    void loadAcademicRefs();
  }, [loadAcademicRefs]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role,
        username,
        full_name: fullName,
        nis: role === "student" ? nis : undefined,
        class_id: role === "student" && classId ? classId : null,
        subject_ids: role === "teacher" && subjectId ? [subjectId] : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || "Gagal membuat akun");
      return;
    }
    setTempPasswordAlert(
      `Akun "${data.username}" berhasil dibuat. Password sementara (salin sekarang, tidak ditampilkan ulang): ${data.temporaryPassword}`
    );
    toast.success("Pengguna berhasil ditambahkan.");
    setUsername("");
    setFullName("");
    setNis("");
    loadUsers();
  }

  async function handleToggleActive(profileId: string, currentActive: boolean) {
    const res = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "toggle_active",
        profileId,
        isActive: !currentActive,
      }),
    });
    if (res.ok) {
      toast.success("Status akun diperbarui.");
      loadUsers();
    }
  }

  async function handleResetPassword(profileId: string) {
    const res = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "reset_password",
        profileId,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || "Gagal reset password");
      return;
    }
    setTempPasswordAlert(
      `Reset password untuk "${data.username}" berhasil. Password sementara baru (tampil sekali): ${data.temporaryPassword}`
    );
    toast.success("Password sementara baru telah dibuat.");
  }

  async function handleAccountImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || importingRef.current) {
      e.target.value = "";
      return;
    }
    importingRef.current = true;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/admin/users/import", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Import gagal");
        return;
      }
      setImportSummary(data as ImportResultSummary);
      toast.success(
        `Import selesai: ${data.createdCount} dibuat, ${data.skippedCount} dilewati.`
      );
      loadUsers();
    } finally {
      importingRef.current = false;
      setImporting(false);
      e.target.value = "";
    }
  }

  function handleDownloadImportSummaryCsv() {
    if (!importSummary || importSummary.created.length === 0) return;
    const headers = [
      "role",
      "username",
      "full_name",
      "nis",
      "nip",
      "kelas",
      "password",
      "sumber_password",
      "status_login",
    ];
    const lines = [
      headers.map((h) => sanitizeCsvField(h)).join(","),
      ...importSummary.created.map((row) =>
        [
          IMPORT_ROLE_LABELS[row.role] || row.role,
          row.username,
          row.full_name,
          row.nis || "",
          row.nip || "",
          row.class_name || "",
          row.temporaryPassword,
          row.passwordSource === "excel" ? "Dari Excel" : "Acak (Sistem)",
          row.mustChangePassword ? "Wajib Ganti Saat Login" : "Langsung Login",
        ]
          .map((cell) => sanitizeCsvField(String(cell)))
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hasil-import-akun.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const visibleStudentProfileIds = students
    .map((s) => s.profiles?.id)
    .filter((id): id is string => Boolean(id));
  const selectedStudentSet = new Set(selectedStudentIds);
  const allVisibleSelected =
    visibleStudentProfileIds.length > 0 &&
    visibleStudentProfileIds.every((id) => selectedStudentSet.has(id));
  const classlessStudentProfileIds = students
    .filter((s) => !s.classes?.name && s.profiles?.id)
    .map((s) => s.profiles.id);

  function toggleStudentSelection(profileId: string) {
    setSelectedStudentIds((prev) =>
      prev.includes(profileId) ? prev.filter((id) => id !== profileId) : [...prev, profileId]
    );
  }

  function toggleAllVisibleStudents() {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleStudentProfileIds);
      setSelectedStudentIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedStudentIds((prev) => [...new Set([...prev, ...visibleStudentProfileIds])]);
    }
  }

  function openSingleDeleteDialog(student: StudentListRow) {
    const profileId = student.profiles?.id;
    if (!profileId) return;
    setDeleteDialog({
      profileIds: [profileId],
      label: `${student.profiles.full_name} (@${student.profiles.username}, NIS ${student.nis})`,
      requiresForce: false,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
    });
  }

  function openBulkDeleteDialog() {
    if (selectedStudentIds.length === 0) return;
    setDeleteDialog({
      profileIds: selectedStudentIds.slice(0, 200),
      label: `${Math.min(selectedStudentIds.length, 200)} akun siswa terpilih`,
      requiresForce: false,
      attemptsCount: 0,
      studentsWithHistoryCount: 0,
    });
  }

  async function confirmDeleteStudents(force: boolean) {
    if (!deleteDialog || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/admin/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileIds: deleteDialog.profileIds,
          force,
        }),
      });
      const data = await res.json();

      if (res.status === 409 && data.requiresForce) {
        setDeleteDialog((prev) =>
          prev
            ? {
                ...prev,
                requiresForce: true,
                attemptsCount: data.attemptsCount || 0,
                studentsWithHistoryCount: data.studentsWithHistoryCount || 0,
                errorMessage: data.error,
              }
            : null
        );
        return;
      }

      if (!res.ok) {
        toast.error(data.error || "Gagal menghapus akun siswa");
        return;
      }

      const deletedSet = new Set<string>(data.deletedProfileIds || deleteDialog.profileIds);
      setSelectedStudentIds((prev) => prev.filter((id) => !deletedSet.has(id)));
      setDeleteDialog(null);
      toast.success(`${data.deletedCount ?? deletedSet.size} akun siswa berhasil dihapus.`);
      loadUsers();
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        Memuat data pengguna sekolah...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Kelola Siswa, Guru & Pengawas</h1>
          <p className="text-sm text-slate-500">
            Download template Excel multi-role (Siswa, Guru, Pengawas) beserta kolom password, import akun massal, dan penugasan guru mata pelajaran.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/api/admin/users/template">
            <Button variant="outline" size="sm">
              <FileSpreadsheet className="h-4 w-4" /> Download Template Excel
            </Button>
          </a>
          <a href="/api/admin/students/export?format=csv">
            <Button variant="outline" size="sm">
              <Download className="h-4 w-4" /> Export CSV
            </Button>
          </a>
          <a href="/api/admin/students/export?format=xlsx">
            <Button variant="outline" size="sm">
              <Download className="h-4 w-4" /> Export Excel
            </Button>
          </a>
          <Link href="/admin/documents">
            <Button variant="outline" size="sm">
              <Printer className="h-4 w-4" /> Cetak Kartu / Absen
            </Button>
          </Link>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-900 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800">
            <Upload className="h-4 w-4" />
            {importing ? "Mengimpor..." : "Import Akun (.xlsx / .csv)"}
            <input
              type="file"
              accept=".xlsx,.csv"
              className="hidden"
              onChange={handleAccountImport}
              disabled={importing}
            />
          </label>
        </div>
      </div>

      {tempPasswordAlert && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950">
          {tempPasswordAlert}
        </div>
      )}

      {importSummary && (
        <Card className="border-blue-200">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>Hasil Import Akun</CardTitle>
                <CardDescription>
                  {importSummary.createdCount} akun berhasil dibuat, {importSummary.skippedCount}{" "}
                  baris dilewati. Password yang diisi di Excel langsung aktif dipakai saat login.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                {importSummary.created.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleDownloadImportSummaryCsv}
                  >
                    <Download className="h-4 w-4" /> Download Hasil (.csv)
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setImportSummary(null)}
                  aria-label="Tutup ringkasan import"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {importSummary.autoCreatedClasses && importSummary.autoCreatedClasses.length > 0 && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                Kelas baru dibuat otomatis dari Excel:{" "}
                <span className="font-semibold">
                  {importSummary.autoCreatedClasses.join(", ")}
                </span>
              </div>
            )}
            {importSummary.created.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Role</th>
                      <th className="px-3 py-2 font-semibold">Username</th>
                      <th className="px-3 py-2 font-semibold">Nama Lengkap</th>
                      <th className="px-3 py-2 font-semibold">NIS / NIP</th>
                      <th className="px-3 py-2 font-semibold">Kelas</th>
                      <th className="px-3 py-2 font-semibold">Password</th>
                      <th className="px-3 py-2 font-semibold">Status Login</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importSummary.created.map((row) => (
                      <tr key={`${row.role}-${row.username}`}>
                        <td className="px-3 py-2 font-medium text-slate-700">
                          {IMPORT_ROLE_LABELS[row.role] || row.role}
                        </td>
                        <td className="px-3 py-2">
                          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">
                            {row.username}
                          </code>
                        </td>
                        <td className="px-3 py-2 text-slate-800">{row.full_name}</td>
                        <td className="px-3 py-2 text-slate-600">
                          {row.nis || row.nip || "-"}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {row.class_name || "-"}
                        </td>
                        <td className="px-3 py-2">
                          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-semibold">
                            {row.temporaryPassword}
                          </code>
                        </td>
                        <td className="px-3 py-2">
                          {row.passwordSource === "excel" && !row.mustChangePassword ? (
                            <span className="inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                              Dari Excel (Langsung Login)
                            </span>
                          ) : (
                            <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                              Acak (Wajib Ganti)
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {importSummary.skipped.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <p className="mb-1.5 font-semibold">Baris dilewati ({importSummary.skipped.length}):</p>
                <ul className="list-disc space-y-1 pl-4">
                  {importSummary.skipped.map((s) => (
                    <li key={`${s.rowNumber}-${s.username}`}>
                      Baris {s.rowNumber} — {s.username || "(kosong)"}: {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Tambah Akun Pengguna</CardTitle>
          <CardDescription>
            Sistem menghasilkan password sementara secara acak (CSPRNG) dan mewajibkan ganti
            password pada login awal.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateUser} className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Role</Label>
              <SelectNative
                value={role}
                onChange={(e) => setRole(e.target.value as "student" | "teacher" | "supervisor")}
              >
                <option value="student">Siswa</option>
                <option value="teacher">Guru</option>
                <option value="supervisor">Pengawas</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Username</Label>
              <Input
                required
                placeholder="nis atau username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Nama Lengkap</Label>
              <Input
                required
                placeholder="Nama Lengkap"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            {role === "student" && (
              <>
                <div className="space-y-1">
                  <Label>NIS</Label>
                  <Input
                    required
                    placeholder="202601001"
                    value={nis}
                    onChange={(e) => setNis(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Kelas</Label>
                  <SelectNative value={classId} onChange={(e) => setClassId(e.target.value)}>
                    <option value="">-- Pilih Kelas --</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </SelectNative>
                </div>
              </>
            )}

            {role === "teacher" && (
              <div className="space-y-1">
                <Label>Mata Pelajaran Utama</Label>
                <SelectNative value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
                  <option value="">-- Pilih Mapel --</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SelectNative>
              </div>
            )}

            <div className="flex items-end">
              <Button type="submit" className="w-full">
                <Plus className="h-4 w-4" /> Buat Pengguna
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Search */}
      <div className="relative max-w-sm">
        <Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Cari nama, username, atau NIS..."
          className="pl-9"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {/* Students Table */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Daftar Siswa ({students.length})</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              {classlessStudentProfileIds.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setSelectedStudentIds(classlessStudentProfileIds)}
                >
                  Pilih Tanpa Kelas ({classlessStudentProfileIds.length})
                </Button>
              )}
              {selectedStudentIds.length > 0 && (
                <>
                  <span className="text-xs font-medium text-slate-600">
                    {selectedStudentIds.length} dipilih
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedStudentIds([])}
                  >
                    Batal Pilih
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={openBulkDeleteDialog}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Hapus Terpilih (
                    {Math.min(selectedStudentIds.length, 200)})
                  </Button>
                </>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="border-b bg-slate-50 text-xs text-slate-600 uppercase">
                <tr>
                  <th className="w-10 p-3">
                    <input
                      type="checkbox"
                      aria-label="Pilih semua siswa"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisibleStudents}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                  </th>
                  <th className="p-3">NIS</th>
                  <th className="p-3">Nama & Username</th>
                  <th className="p-3">Kelas</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {students.map((s) => {
                  const profileId = s.profiles?.id;
                  const isChecked = Boolean(profileId && selectedStudentSet.has(profileId));
                  return (
                    <tr key={s.id} className={isChecked ? "bg-rose-50/40" : undefined}>
                      <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Pilih ${s.profiles?.full_name || s.nis}`}
                          checked={isChecked}
                          disabled={!profileId}
                          onChange={() => profileId && toggleStudentSelection(profileId)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                      </td>
                      <td className="p-3 font-mono">{s.nis}</td>
                      <td className="p-3">
                        <p className="font-semibold">{s.profiles?.full_name}</p>
                        <p className="text-xs text-slate-500">@{s.profiles?.username}</p>
                      </td>
                      <td className="p-3">{s.classes?.name || "-"}</td>
                      <td className="p-3">
                        <Badge variant={s.profiles?.is_active ? "success" : "default"}>
                          {s.profiles?.is_active ? "Aktif" : "Nonaktif"}
                        </Badge>
                      </td>
                      <td className="space-x-2 p-3 text-right whitespace-nowrap">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!s.profiles?.id}
                          onClick={() => s.profiles?.id && handleResetPassword(s.profiles.id)}
                        >
                          <KeyRound className="h-3.5 w-3.5" /> Reset Password
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!s.profiles?.id}
                          onClick={() =>
                            s.profiles?.id &&
                            handleToggleActive(s.profiles.id, Boolean(s.profiles.is_active))
                          }
                        >
                          {s.profiles?.is_active ? "Nonaktifkan" : "Aktifkan"}
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => openSingleDeleteDialog(s)}
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Hapus
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(deleteDialog)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteDialog(null);
        }}
      >
        <DialogContent className="max-w-md">
          {deleteDialog && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2.5 text-slate-900">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700">
                    <AlertTriangle className="h-5 w-5" />
                  </span>
                  <span>
                    {deleteDialog.requiresForce
                      ? "Konfirmasi Hapus Permanen Beserta Riwayat Ujian"
                      : "Hapus Akun Siswa?"}
                  </span>
                </DialogTitle>
                <DialogDescription>
                  Target: <strong className="text-slate-900">{deleteDialog.label}</strong>
                </DialogDescription>
              </DialogHeader>

              {deleteDialog.requiresForce ? (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                  <p className="font-semibold">Peringatan Data Ujian:</p>
                  <p className="mt-1">
                    {deleteDialog.errorMessage ||
                      `${deleteDialog.studentsWithHistoryCount} siswa sudah memiliki ${deleteDialog.attemptsCount} riwayat pengerjaan ujian. Menghapus permanen akan ikut menghapus seluruh jawaban dan nilainya.`}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  Akun login, profil, dan data siswa akan dihapus permanen dan tidak bisa login lagi.
                </p>
              )}

              <div className="mt-2 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  onClick={() => setDeleteDialog(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={deleting}
                  onClick={() => confirmDeleteStudents(deleteDialog.requiresForce)}
                >
                  {deleting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Menghapus...
                    </>
                  ) : deleteDialog.requiresForce ? (
                    "Ya, Hapus Permanen & Nilai Ujian"
                  ) : (
                    "Ya, Hapus Akun Siswa"
                  )}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Teachers & Supervisors */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Guru ({teachers.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {teachers.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5"
              >
                <div>
                  <p className="font-semibold">{t.profiles?.full_name}</p>
                  <p className="text-slate-500">@{t.profiles?.username}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!t.profiles?.id}
                  onClick={() => t.profiles?.id && handleResetPassword(t.profiles.id)}
                >
                  Reset Password
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Pengawas Ujian ({supervisors.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {supervisors.map((sup) => (
              <div
                key={sup.id}
                className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5"
              >
                <div>
                  <p className="font-semibold">{sup.full_name}</p>
                  <p className="text-slate-500">@{sup.username}</p>
                </div>
                <Badge variant={sup.is_active ? "success" : "default"}>
                  {sup.is_active ? "Aktif" : "Nonaktif"}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
