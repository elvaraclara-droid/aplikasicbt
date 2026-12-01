import { NextResponse } from "next/server";
import { isSupabaseAdminConfigured, isSupabasePublicConfigured } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET() {
  const publicReady = isSupabasePublicConfigured();
  const adminReady = isSupabaseAdminConfigured();

  let dbConnected = false;
  let dbError: string | null = null;

  if (publicReady && adminReady) {
    try {
      const admin = createSupabaseAdminClient();
      const { error } = await admin
        .from("system_settings")
        .select("key", { head: true, count: "exact" });
      if (error) {
        console.error("[HealthCheck] Database probe error:", error.message);
        dbError = "Koneksi basis data gagal";
      } else {
        dbConnected = true;
      }
    } catch (err) {
      console.error("[HealthCheck] Unexpected error:", (err as Error).message);
      dbError = "Kesalahan internal basis data";
    }
  }

  return NextResponse.json({
    app: "CBT SMART EXAM",
    tagline: "SMART EXAMINATION, SECURE ASSESSMENT.",
    serverTime: new Date().toISOString(),
    supabase: {
      publicConfigured: publicReady,
      adminConfigured: adminReady,
      dbConnected,
      dbError,
    },
  });
}
