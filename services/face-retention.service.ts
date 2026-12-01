import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordAuditLog } from "@/lib/security/audit";
import type { UserRole } from "@/types/database";

const STORAGE_REMOVE_BATCH_SIZE = 100;

export interface FaceRetentionPurgeResult {
  expiredRecordsScanned: number;
  storageObjectsDeleted: number;
  dbRecordsScrubbed: number;
}

/**
 * Deletes expired biometric snapshots from private Supabase Storage and
 * scrubs expired metadata rows via `cleanup_expired_face_records`.
 */
export async function purgeExpiredFaceSnapshots(params?: {
  actorId?: string | null;
  actorRole?: UserRole | null;
}): Promise<FaceRetentionPurgeResult> {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  const { data: expiredRows, error: fetchErr } = await admin
    .from("face_verification_records")
    .select("id, school_id, snapshot_storage_path")
    .is("deleted_at", null)
    .lte("retention_expires_at", nowIso)
    .limit(500);

  if (fetchErr) {
    throw new Error(fetchErr.message);
  }

  const rows = expiredRows || [];
  const storagePaths = Array.from(
    new Set(
      rows
        .map((r) => r.snapshot_storage_path)
        .filter((p): p is string => Boolean(p && p.trim().length > 0))
    )
  );

  let storageObjectsDeleted = 0;
  for (let i = 0; i < storagePaths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
    const batch = storagePaths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
    const { data: removed, error: removeErr } = await admin.storage
      .from("student-uploads")
      .remove(batch);
    if (!removeErr) {
      storageObjectsDeleted += removed?.length ?? batch.length;
    }
  }

  let dbRecordsScrubbed = 0;
  const { data: rpcCount, error: rpcErr } = await admin.rpc("cleanup_expired_face_records");
  if (!rpcErr && typeof rpcCount === "number") {
    dbRecordsScrubbed = rpcCount;
  } else {
    const ids = rows.map((r) => r.id);
    if (ids.length > 0) {
      const { error: updErr } = await admin
        .from("face_verification_records")
        .update({
          snapshot_storage_path: null,
          deleted_at: nowIso,
          verification_note: "[Snapshot metadata purged per retention policy]",
        })
        .in("id", ids)
        .is("deleted_at", null);
      if (updErr) {
        throw new Error(updErr.message);
      }
      dbRecordsScrubbed = ids.length;
    }
  }

  if (dbRecordsScrubbed > 0 || storageObjectsDeleted > 0) {
    await recordAuditLog({
      schoolId: null,
      actorId: params?.actorId ?? null,
      actorRole: params?.actorRole ?? null,
      action: "FACE_RETENTION_CLEANUP",
      entityType: "face_verification_records",
      metadata: {
        expiredRecordsScanned: rows.length,
        storageObjectsDeleted,
        dbRecordsScrubbed,
      },
    });
  }

  return {
    expiredRecordsScanned: rows.length,
    storageObjectsDeleted,
    dbRecordsScrubbed,
  };
}
