import type { SupabaseClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env";

export const SCHOOL_LOGO_BUCKET = "school-assets";
export const MAX_SCHOOL_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB

export type SchoolLogoFileType = "png" | "jpg";

export interface ValidatedSchoolLogo {
  type: SchoolLogoFileType;
  contentType: "image/png" | "image/jpeg";
  ext: "png" | "jpg";
}

export interface SchoolBranding {
  id: string;
  name: string;
  code: string;
  city: string | null;
  logoPath: string | null;
  logoUrl: string | null;
}

export interface SchoolLogoAsset {
  buffer: Buffer;
  type: SchoolLogoFileType;
  contentType: "image/png" | "image/jpeg";
  dimensions: { width: number; height: number } | null;
}

/**
 * Validates raw file magic bytes so only true PNG or JPEG images are accepted (rejecting SVG/HTML XSS payloads)
 * and guarantees direct compatibility with jsPDF and DOCX ImageRun.
 */
export function validateSchoolLogoBytes(
  buffer: Buffer
): ValidatedSchoolLogo | null {
  if (buffer.length < 12) return null;

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { type: "png", contentType: "image/png", ext: "png" };
  }

  // JPEG signature: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { type: "jpg", contentType: "image/jpeg", ext: "jpg" };
  }

  return null;
}

/**
 * Extracts pixel width and height directly from PNG IHDR or JPEG SOF markers.
 */
export function readImageDimensions(
  buffer: Buffer,
  type: SchoolLogoFileType
): { width: number; height: number } | null {
  try {
    if (type === "png" && buffer.length >= 24) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }

    if (type === "jpg") {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1];
        // Skip padding 0xFF and standalone markers (SOI/EOI/RST)
        if (marker === 0xff || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd9)) {
          offset += 2;
          continue;
        }
        if (offset + 4 >= buffer.length) break;
        const segmentLength = buffer.readUInt16BE(offset + 2);
        if (segmentLength < 2) break;

        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        const isSofMarker =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);

        if (isSofMarker && offset + 9 < buffer.length) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          if (width > 0 && height > 0) return { width, height };
          return null;
        }

        offset += 2 + segmentLength;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Scales natural dimensions proportionally to fit inside a max bounding box.
 */
export function fitInsideBox(
  dims: { width: number; height: number } | null,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    const side = Math.min(maxWidth, maxHeight);
    return { width: side, height: side };
  }
  const scale = Math.min(maxWidth / dims.width, maxHeight / dims.height);
  return {
    width: Math.max(1, Math.round(dims.width * scale * 100) / 100),
    height: Math.max(1, Math.round(dims.height * scale * 100) / 100),
  };
}

/**
 * Builds the public CDN URL for a stored school logo inside the `school-assets` bucket.
 */
export function getSchoolLogoPublicUrl(
  logoPath: string | null | undefined
): string | null {
  if (!logoPath || !publicEnv.supabaseUrl) return null;
  const cleanBase = publicEnv.supabaseUrl.replace(/\/+$/, "");
  const cleanPath = logoPath.replace(/^\/+/, "");
  return `${cleanBase}/storage/v1/object/public/${SCHOOL_LOGO_BUCKET}/${cleanPath}`;
}

/**
 * Loads school identity and resolved logo URL for dashboards, exam headers, and templates.
 */
export async function loadSchoolBranding(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, "public", any>,
  schoolId: string | null | undefined
): Promise<SchoolBranding | null> {
  if (!schoolId) return null;
  const { data } = await admin
    .from("schools")
    .select("id, name, code, city, logo_path")
    .eq("id", schoolId)
    .maybeSingle();

  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    code: data.code,
    city: data.city || null,
    logoPath: data.logo_path || null,
    logoUrl: getSchoolLogoPublicUrl(data.logo_path),
  };
}

/**
 * Downloads and validates raw school logo bytes from Storage for server-side PDF & DOCX embedding.
 */
export async function downloadSchoolLogoAsset(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, "public", any>,
  logoPath: string | null | undefined
): Promise<SchoolLogoAsset | null> {
  if (!logoPath) return null;
  try {
    const { data, error } = await admin.storage
      .from(SCHOOL_LOGO_BUCKET)
      .download(logoPath);
    if (error || !data) return null;

    const buffer = Buffer.from(await data.arrayBuffer());
    const validated = validateSchoolLogoBytes(buffer);
    if (!validated) return null;

    return {
      buffer,
      type: validated.type,
      contentType: validated.contentType,
      dimensions: readImageDimensions(buffer, validated.type),
    };
  } catch {
    return null;
  }
}
