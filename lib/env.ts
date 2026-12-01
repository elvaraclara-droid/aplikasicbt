import crypto from "crypto";
import { publicEnv, isSupabasePublicConfigured } from "@/lib/public-env";

export { publicEnv, isSupabasePublicConfigured };

function deriveScopedSecret(domain: string, serviceRoleKey: string, devFallback: string): string {
  if (serviceRoleKey) {
    return crypto
      .createHmac("sha256", serviceRoleKey)
      .update(`cbt-smart-exam:${domain}`)
      .digest("hex");
  }
  if (process.env.NODE_ENV !== "production") {
    return devFallback;
  }
  throw new Error(`Missing required server secret for ${domain} in production.`);
}

export function getServerEnv() {
  if (typeof window !== "undefined") {
    throw new Error("SECURITY VIOLATION: getServerEnv() cannot run in the browser.");
  }
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  return {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || "",
    supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
    serviceRoleKey,
    tokenHashPepper:
      process.env.TOKEN_HASH_PEPPER ||
      deriveScopedSecret(
        "token-hash-pepper",
        serviceRoleKey,
        "dev-only-token-pepper-change-in-production"
      ),
    sessionSigningSecret:
      process.env.SESSION_SIGNING_SECRET ||
      deriveScopedSecret(
        "session-signing-secret",
        serviceRoleKey,
        "dev-only-session-secret-change-in-production"
      ),
    faceVerificationProvider:
      process.env.FACE_VERIFICATION_PROVIDER || "local_quality_plus_supervisor",
    faceVerificationApiUrl: process.env.FACE_VERIFICATION_API_URL || "",
    faceVerificationApiKey: process.env.FACE_VERIFICATION_API_KEY || "",
  };
}

export function isSupabaseAdminConfigured(): boolean {
  if (!isSupabasePublicConfigured()) return false;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  return Boolean(
    serviceRoleKey && !serviceRoleKey.includes("your-supabase-service-role-key")
  );
}
