import ExcelJS from "exceljs";

export type ImportableAccountRole = "student" | "teacher" | "supervisor";

export interface ParsedAccountImportRow {
  rowNumber: number;
  role: ImportableAccountRole | null;
  rawRole: string;
  username: string;
  password: string | null;
  full_name: string;
  nis?: string;
  nisn?: string;
  class_code?: string;
  gender: "L" | "P";
  nip?: string;
  subject_codes: string[];
  display_email?: string;
  phone?: string;
}

export interface SchoolReferenceCatalog {
  schoolName?: string | null;
  classes: Array<{ code: string; name: string }>;
  subjects: Array<{ code: string; name: string }>;
}

export const ACCOUNT_IMPORT_USERNAME_REGEX = /^[a-zA-Z0-9_.-]{3,64}$/;
export const MIN_CUSTOM_IMPORT_PASSWORD_LENGTH = 6;
export const MAX_CUSTOM_IMPORT_PASSWORD_LENGTH = 128;

const HEADER_ALIASES: Record<string, string> = {
  role: "role",
  peran: "role",
  jenis_akun: "role",
  username: "username",
  user: "username",
  password: "password",
  kata_sandi: "password",
  sandi: "password",
  full_name: "full_name",
  nama_lengkap: "full_name",
  nama: "full_name",
  nis: "nis",
  nisn: "nisn",
  class_code: "class_code",
  kode_kelas: "class_code",
  kelas: "class_code",
  nama_kelas: "class_code",
  rombel: "class_code",
  kelas_siswa: "class_code",
  class: "class_code",
  gender: "gender",
  jenis_kelamin: "gender",
  jk: "gender",
  nip: "nip",
  subject_code: "subject_code",
  kode_mapel: "subject_code",
  mapel: "subject_code",
  email: "email",
  display_email: "email",
  phone: "phone",
  no_hp: "phone",
  telepon: "phone",
};

function normalizeHeaderKey(raw: string): string {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  return HEADER_ALIASES[key] || key;
}

/**
 * Normalizes role labels in Indonesian or English (`siswa`, `guru`, `pengawas`, etc.).
 * Empty role preserves legacy student-only CSV/Excel compatibility.
 */
export function normalizeImportRole(
  raw: string | undefined
): ImportableAccountRole | null {
  const clean = (raw || "").trim().toLowerCase();
  if (!clean) return "student";
  if (["student", "siswa", "murid", "peserta"].includes(clean)) return "student";
  if (["teacher", "guru", "pengajar", "pendidik"].includes(clean)) return "teacher";
  if (["supervisor", "pengawas", "proktor"].includes(clean)) return "supervisor";
  return null;
}

export function normalizeImportGender(raw: string | undefined): "L" | "P" {
  const clean = (raw || "").trim().toUpperCase();
  if (clean === "P" || clean.startsWith("PEREMPUAN") || clean === "W" || clean === "F") {
    return "P";
  }
  return "L";
}

/**
 * Validates optional admin-supplied custom password from Excel/CSV.
 */
export function validateCustomImportPassword(
  password: string | null | undefined
): { valid: true } | { valid: false; error: string } {
  if (!password) return { valid: true };
  if (password.length < MIN_CUSTOM_IMPORT_PASSWORD_LENGTH) {
    return {
      valid: false,
      error: `Password minimal ${MIN_CUSTOM_IMPORT_PASSWORD_LENGTH} karakter`,
    };
  }
  if (password.length > MAX_CUSTOM_IMPORT_PASSWORD_LENGTH) {
    return { valid: false, error: "Password terlalu panjang (maks. 128 karakter)" };
  }
  return { valid: true };
}

/**
 * Collapses repeated spaces and uppercases a class code/name for exact lookup.
 */
export function normalizeClassLookupKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toUpperCase();
}

/**
 * Removes whitespace and common separators (`-`, `_`, `.`, `/`) so variants like
 * `XII-1` or `XII.1` still match an existing `XII 1` class.
 */
export function normalizeClassCompactKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s\-_./]+/g, "");
}

/**
 * Infers `grade_level` (max 16 chars) when auto-creating a class from Excel `class_code`.
 */
export function inferGradeLevelFromClassName(raw: string): string {
  const clean = normalizeClassLookupKey(raw);
  if (!clean) return "UMUM";

  const match = clean.match(/^(XII|XI|X|VIII|VII|IX|12|11|10|9|8|7|6|5|4|3|2|1)(?:$|[\s\-_./A-Z0-9])/);
  if (match) {
    return match[1].slice(0, 16);
  }

  return clean.split(/[\s\-_./]+/)[0].slice(0, 16) || "UMUM";
}

/**
 * Safely extracts text from ExcelJS cell values (handles numbers, richText, hyperlinks, formulas).
 */
export function extractExcelCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const obj = value as {
      richText?: Array<{ text?: string }>;
      text?: string;
      result?: unknown;
    };
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => part.text || "")
        .join("")
        .trim();
    }
    if (obj.result !== undefined) {
      return extractExcelCellText(obj.result);
    }
    if (typeof obj.text === "string") {
      return obj.text.trim();
    }
  }
  return String(value).trim();
}

function splitCsvRow(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      cols.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cols.push(current.trim());
  return cols;
}

function rowMapToParsedRow(
  rowObj: Record<string, string>,
  rowNumber: number
): ParsedAccountImportRow | null {
  const username = (rowObj.username || "").trim();
  const fullName = (rowObj.full_name || "").trim();
  const nis = (rowObj.nis || "").trim();
  const rawRole = (rowObj.role || "").trim();

  // Skip completely blank trailing lines
  if (!username && !fullName && !nis && !rawRole && !rowObj.password) {
    return null;
  }

  const rawPassword = rowObj.password ?? "";
  const password = rawPassword.trim().length > 0 ? rawPassword.trim() : null;
  const subjectCodes = (rowObj.subject_code || "")
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    rowNumber,
    role: normalizeImportRole(rawRole),
    rawRole,
    username,
    password,
    full_name: fullName,
    nis: nis || undefined,
    nisn: (rowObj.nisn || "").trim() || undefined,
    class_code: (rowObj.class_code || "").trim() || undefined,
    gender: normalizeImportGender(rowObj.gender),
    nip: (rowObj.nip || "").trim() || undefined,
    subject_codes: subjectCodes,
    display_email: (rowObj.email || "").trim() || undefined,
    phone: (rowObj.phone || "").trim() || undefined,
  };
}

/**
 * Parses UTF-8 CSV content supporting quoted names, optional role, and optional password columns.
 */
export function parseAccountsFromCsv(text: string): ParsedAccountImportRow[] {
  const cleanText = text.replace(/^\uFEFF/, "");
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = splitCsvRow(lines[0]).map(normalizeHeaderKey);
  const rows: ParsedAccountImportRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvRow(lines[i]);
    const rowObj: Record<string, string> = {};
    headers.forEach((key, idx) => {
      if (key) rowObj[key] = cols[idx] || "";
    });
    const parsed = rowMapToParsedRow(rowObj, i + 1);
    if (parsed) rows.push(parsed);
  }
  return rows;
}

/**
 * Parses the first worksheet of an `.xlsx` buffer supporting Siswa, Guru, Pengawas, and optional Password.
 */
export async function parseAccountsFromXlsx(
  buffer: ArrayBuffer | Uint8Array | Buffer
): Promise<ParsedAccountImportRow[]> {
  const workbook = new ExcelJS.Workbook();
  // @ts-expect-error ExcelJS load accepts Buffer/Uint8Array/ArrayBuffer across Node versions
  await workbook.xlsx.load(buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const headers: string[] = [];
  const rows: ParsedAccountImportRow[] = [];

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) {
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        headers[colNumber] = normalizeHeaderKey(extractExcelCellText(cell.value));
      });
      return;
    }

    const rowObj: Record<string, string> = {};
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const key = headers[colNumber];
      if (key) {
        rowObj[key] = extractExcelCellText(cell.value);
      }
    });

    const parsed = rowMapToParsedRow(rowObj, rowNumber);
    if (parsed) rows.push(parsed);
  });

  return rows;
}

/**
 * Generates an official `.xlsx` account import template for Siswa, Guru, and Pengawas,
 * including a Password column (text-formatted to preserve leading zeros) and live school class/subject codes.
 */
export async function buildAccountImportTemplateBuffer(
  catalog?: SchoolReferenceCatalog
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CBT SMART EXAM";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Template Akun");
  sheet.columns = [
    { header: "role", key: "role", width: 14 },
    { header: "username", key: "username", width: 20 },
    { header: "password", key: "password", width: 20 },
    { header: "full_name", key: "full_name", width: 30 },
    { header: "nis", key: "nis", width: 16 },
    { header: "nisn", key: "nisn", width: 16 },
    { header: "class_code", key: "class_code", width: 16 },
    { header: "gender", key: "gender", width: 10 },
    { header: "nip", key: "nip", width: 20 },
    { header: "subject_code", key: "subject_code", width: 20 },
    { header: "email", key: "email", width: 26 },
    { header: "phone", key: "phone", width: 16 },
  ];

  // Style header row
  const headerRow = sheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E3A8A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center" };
  });

  // Format text-sensitive columns as plain text so Excel preserves leading zeros on passwords/NIS/NIP/phone
  for (const key of ["username", "password", "nis", "nisn", "class_code", "nip", "subject_code", "phone"]) {
    sheet.getColumn(key).numFmt = "@";
  }

  // Sheet 2: Guidelines, sample rows, and live school class/subject codes
  const guide = workbook.addWorksheet("Petunjuk & Kode");
  guide.columns = [
    { width: 18 },
    { width: 22 },
    { width: 22 },
    { width: 28 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 12 },
    { width: 18 },
    { width: 18 },
    { width: 24 },
    { width: 16 },
  ];

  const titleRow = guide.addRow([
    `PETUNJUK PENGISIAN TEMPLATE AKUN${catalog?.schoolName ? ` — ${catalog.schoolName}` : ""}`,
  ]);
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: "FF1E3A8A" } };
  guide.addRow([]);

  const rules = [
    ["1. Kolom role", "Isi: siswa, guru, atau pengawas (kosong = siswa)."],
    ["2. Kolom username", "Wajib unik (3-64 karakter huruf, angka, titik, strip, atau underscore)."],
    [
      "3. Kolom password",
      "Isi password minimal 6 karakter jika ingin langsung dipakai saat login (tanpa wajib ganti password). Kosongkan bila ingin sistem membuatkan password acak otomatis.",
    ],
    ["4. Kolom full_name", "Nama lengkap pengguna (wajib diisi)."],
    ["5. Khusus Siswa", "Kolom nis wajib diisi. Jika kelas pada kolom class_code belum ada di menu Sekolah, sistem akan membuatkan kelas tersebut secara otomatis saat import."],
    ["6. Khusus Guru", "Kolom nip & subject_code opsional (bisa beberapa kode mapel dipisah koma, misal: MTK-X, MAT-XI)."],
    ["7. Khusus Pengawas", "Cukup isi role=pengawas, username, password (opsional), dan full_name."],
  ];
  for (const r of rules) {
    const row = guide.addRow(r);
    row.getCell(1).font = { bold: true };
  }

  guide.addRow([]);
  const sampleTitle = guide.addRow(["CONTOH BARIS PENGISIAN (Salin formatnya ke sheet 'Template Akun'):"]);
  sampleTitle.getCell(1).font = { bold: true, color: { argb: "FF0F172A" } };

  const sampleHeader = guide.addRow([
    "role",
    "username",
    "password",
    "full_name",
    "nis",
    "nisn",
    "class_code",
    "gender",
    "nip",
    "subject_code",
    "email",
    "phone",
  ]);
  sampleHeader.eachCell((c) => {
    c.font = { bold: true };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
  });

  const firstClassCode = catalog?.classes?.[0]?.code || "X-IPA-1";
  const firstSubjCode = catalog?.subjects?.[0]?.code || "MTK-X";

  guide.addRow([
    "siswa",
    "202601001",
    "Siswa2026",
    "Ahmad Fauzan",
    "202601001",
    "0091234567",
    firstClassCode,
    "L",
    "",
    "",
    "",
    "081234567890",
  ]);
  guide.addRow([
    "guru",
    "guru.matematika",
    "GuruHebat26",
    "Budi Santoso, S.Pd",
    "",
    "",
    "",
    "L",
    "198501012010011001",
    firstSubjCode,
    "budi@sekolah.sch.id",
    "",
  ]);
  guide.addRow([
    "pengawas",
    "pengawas.r1",
    "Pengawas26",
    "Siti Aminah",
    "",
    "",
    "",
    "P",
    "",
    "",
    "",
    "",
  ]);

  if (catalog && (catalog.classes.length > 0 || catalog.subjects.length > 0)) {
    guide.addRow([]);
    const refHead = guide.addRow(["DAFTAR KODE KELAS SEKOLAH", "NAMA KELAS", "", "DAFTAR KODE MAPEL", "NAMA MAPEL"]);
    refHead.eachCell((c) => {
      if (c.value) c.font = { bold: true, color: { argb: "FF1E3A8A" } };
    });
    const maxLen = Math.max(catalog.classes.length, catalog.subjects.length);
    for (let i = 0; i < maxLen; i++) {
      const cls = catalog.classes[i];
      const sub = catalog.subjects[i];
      guide.addRow([
        cls?.code || "",
        cls?.name || "",
        "",
        sub?.code || "",
        sub?.name || "",
      ]);
    }
  }

  const arrBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
