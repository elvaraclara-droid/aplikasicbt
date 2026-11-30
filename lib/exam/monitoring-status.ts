import type { AttemptStatus } from "@/types/database";

export type ParticipantConnectionStatus = "online" | "offline" | "reconnecting";

/**
 * Default hybrid-batch heartbeat interval is 45s (+ up to 5s initial jitter),
 * so monitoring allows > 105s (over 2 missed intervals) before flagging DISCONNECTED.
 */
export const STALE_HEARTBEAT_THRESHOLD_MS = 105_000;

export const TERMINAL_ATTEMPT_STATUSES = new Set<string>(["SUBMITTED", "TERMINATED"]);
export const TERMINAL_EXAM_STATUSES = new Set<string>(["completed", "cancelled", "archived"]);

export interface MonitoringViewStateInput {
  attemptStatus: AttemptStatus | null;
  storedConnectionStatus?: ParticipantConnectionStatus | null;
  lastHeartbeatAt?: string | null;
  startedAt?: string | null;
  examStatus?: string | null;
  nowMs?: number;
}

export interface MonitoringViewState {
  effectiveStatus: AttemptStatus;
  connectionStatus: ParticipantConnectionStatus;
}

/**
 * Derives authoritative status and connection indicator for Supervisor Monitoring.
 * Prevents finished (`SUBMITTED`), terminated (`TERMINATED`), or stale paused attempts
 * from falsely displaying as `online`.
 */
export function deriveParticipantMonitoringViewState(
  input: MonitoringViewStateInput
): MonitoringViewState {
  const status: AttemptStatus = input.attemptStatus ?? "NOT_STARTED";
  const nowMs = input.nowMs ?? Date.now();
  const examEnded = Boolean(input.examStatus && TERMINAL_EXAM_STATUSES.has(input.examStatus));

  if (status === "NOT_STARTED") {
    return { effectiveStatus: "NOT_STARTED", connectionStatus: "offline" };
  }

  if (TERMINAL_ATTEMPT_STATUSES.has(status) || examEnded) {
    return { effectiveStatus: status, connectionStatus: "offline" };
  }

  const refIso = input.lastHeartbeatAt || input.startedAt;
  const refMs = refIso ? new Date(refIso).getTime() : NaN;
  const isStaleHeartbeat =
    Number.isFinite(refMs) && nowMs - refMs > STALE_HEARTBEAT_THRESHOLD_MS;

  if (isStaleHeartbeat) {
    const nextStatus: AttemptStatus =
      status === "NORMAL" || status === "RESUMED" ? "DISCONNECTED" : status;
    return { effectiveStatus: nextStatus, connectionStatus: "offline" };
  }

  return {
    effectiveStatus: status,
    connectionStatus: input.storedConnectionStatus || "offline",
  };
}
