import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const APP_AUTHOR_CREDIT =
  "Aplikasi ini dibuat oleh Murdani dari Kepulauan Selayar";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatSecondsClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

export function formatDateTimeID(isoValue: string | null | undefined): string {
  if (!isoValue) return "-";
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) return isoValue;
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

/**
 * Formats a Date in the runtime's local calendar date (`YYYY-MM-DD`) for `<input type="date">`.
 */
export function toLocalDateInputValue(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats a Date in local wall-clock time (`YYYY-MM-DDTHH:mm`) for `<input type="datetime-local">`,
 * preventing UTC offsets (e.g. WIB/WITA/WIT) from shifting default inputs hours into the past.
 */
export function toLocalDateTimeInputValue(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${toLocalDateInputValue(date)}T${hours}:${minutes}`;
}
