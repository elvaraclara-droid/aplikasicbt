export type PrintableDocumentType = "cards" | "attendance";

export interface PrintableExamInfo {
  id: string;
  title: string;
  subjectName: string;
  examDate: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
}

export interface PrintableSessionInfo {
  id: string;
  name: string;
  sessionNumber: number;
  roomName: string | null;
  startsAt: string;
  endsAt: string;
}

export interface PrintableClassInfo {
  id: string;
  name: string;
  code: string;
  gradeLevel: string;
}

export interface PrintableParticipantRow {
  studentId: string;
  nis: string;
  nisn: string | null;
  username: string;
  fullName: string;
  classId: string | null;
  className: string;
  classCode: string;
  sessionId: string | null;
  sessionName: string | null;
  roomName: string | null;
  seatNumber: string | null;
  attemptStatus: string | null;
}

export interface PrintableSchoolHeader {
  id: string;
  name: string;
  code: string;
  city: string | null;
  address: string | null;
  npsn: string | null;
  timezone: string;
  logoUrl: string | null;
}

export interface PrintableDocumentPayload {
  docType: PrintableDocumentType;
  scope: "exam" | "class";
  appLoginUrl: string;
  generatedAt: string;
  timeZone: string;
  roomLabel: string | null;
  includeLiveStatus: boolean;
  school: PrintableSchoolHeader;
  exam: PrintableExamInfo | null;
  session: PrintableSessionInfo | null;
  targetClass: PrintableClassInfo | null;
  participants: PrintableParticipantRow[];
  availableClasses: PrintableClassInfo[];
}

/**
 * Chunks items evenly per A4 page (e.g., 6 cards per page on 2x3 grid).
 */
export function chunkItemsForPages<T>(items: T[], perPage = 6): T[][] {
  const safePerPage = Math.max(1, Math.min(24, Math.floor(perPage)));
  if (items.length === 0) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += safePerPage) {
    pages.push(items.slice(i, i + safePerPage));
  }
  return pages;
}

/**
 * Sorts participants deterministically by class name, full name, and NIS.
 */
export function sortPrintableParticipants(
  rows: PrintableParticipantRow[]
): PrintableParticipantRow[] {
  return [...rows].sort((a, b) => {
    const classCmp = a.className.localeCompare(b.className, "id");
    if (classCmp !== 0) return classCmp;
    const nameCmp = a.fullName.localeCompare(b.fullName, "id");
    if (nameCmp !== 0) return nameCmp;
    return a.nis.localeCompare(b.nis, "id");
  });
}

function resolveTimeZoneTag(timeZone: string): string {
  if (timeZone === "Asia/Jakarta") return "WIB";
  if (timeZone === "Asia/Makassar" || timeZone === "Asia/Ujung_Pandang") return "WITA";
  if (timeZone === "Asia/Jayapura") return "WIT";
  return "";
}

/**
 * Validates an IANA timeZone identifier safely before passing it to `Intl.DateTimeFormat`.
 */
export function resolveSafeTimeZone(
  rawTimeZone: string | null | undefined,
  fallback = "Asia/Makassar"
): string {
  const candidate = (rawTimeZone || "").trim();
  if (!candidate) return fallback;
  try {
    new Intl.DateTimeFormat("id-ID", { timeZone: candidate });
    return candidate;
  } catch {
    return fallback;
  }
}

/**
 * Formats an Indonesian exam date/time range cleanly for headers and PDF cells.
 */
export function formatExamWindowLabel(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  timeZone = "Asia/Makassar"
): string {
  if (!startsAt) return "-";
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) return "-";
  const safeTz = resolveSafeTimeZone(timeZone);
  const tzTag = resolveTimeZoneTag(safeTz);
  const suffix = tzTag ? ` ${tzTag}` : "";

  const datePart = new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: safeTz,
  }).format(start);
  const startTime = new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: safeTz,
  }).format(start);

  if (!endsAt) return `${datePart}, ${startTime}${suffix}`;
  const end = new Date(endsAt);
  if (Number.isNaN(end.getTime())) return `${datePart}, ${startTime}${suffix}`;
  const endTime = new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: safeTz,
  }).format(end);
  return `${datePart}, ${startTime} - ${endTime}${suffix}`;
}

/**
 * Maps internal attempt status into a concise attendance remark label when live status is included.
 */
export function formatLiveAttendanceStatus(status: string | null): string {
  if (!status) return "Belum Login";
  switch (status) {
    case "SUBMITTED":
      return "Hadir (Selesai)";
    case "TERMINATED":
      return "Dihentikan";
    case "PAUSED":
    case "LOCKED":
    case "PENDING_SUPERVISOR_APPROVAL":
      return "Hadir (Dijeda/Kunci)";
    case "DISCONNECTED":
      return "Hadir (Terputus)";
    default:
      return "Hadir (Aktif)";
  }
}
