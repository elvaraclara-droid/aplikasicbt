import { describe, expect, it } from "vitest";
import {
  deriveParticipantMonitoringViewState,
  STALE_HEARTBEAT_THRESHOLD_MS,
} from "@/lib/exam/monitoring-status";

describe("Supervisor Monitoring Connection Status", () => {
  const baseNow = new Date("2026-12-01T08:00:00.000Z").getTime();

  it("forces connectionStatus offline for SUBMITTED and TERMINATED attempts even if DB says online", () => {
    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "SUBMITTED",
        storedConnectionStatus: "online",
        lastHeartbeatAt: "2026-12-01T07:59:50.000Z",
        examStatus: "active",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "SUBMITTED", connectionStatus: "offline" });

    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "TERMINATED",
        storedConnectionStatus: "online",
        lastHeartbeatAt: "2026-12-01T07:59:50.000Z",
        examStatus: "active",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "TERMINATED", connectionStatus: "offline" });
  });

  it("forces offline when exam is completed or cancelled", () => {
    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "RESUMED",
        storedConnectionStatus: "online",
        lastHeartbeatAt: "2026-12-01T07:59:50.000Z",
        examStatus: "completed",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "RESUMED", connectionStatus: "offline" });
  });

  it("keeps healthy hybrid_batch participants online at 60s without false DISCONNECTED flashes", () => {
    const sixtySecAgo = new Date(baseNow - 60_000).toISOString();
    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "NORMAL",
        storedConnectionStatus: "online",
        lastHeartbeatAt: sixtySecAgo,
        examStatus: "active",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "NORMAL", connectionStatus: "online" });
  });

  it("marks stale NORMAL/RESUMED as DISCONNECTED+offline and stale PAUSED/WARNING as offline without dropping status", () => {
    const staleIso = new Date(baseNow - (STALE_HEARTBEAT_THRESHOLD_MS + 5_000)).toISOString();

    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "NORMAL",
        storedConnectionStatus: "online",
        lastHeartbeatAt: staleIso,
        examStatus: "active",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "DISCONNECTED", connectionStatus: "offline" });

    expect(
      deriveParticipantMonitoringViewState({
        attemptStatus: "PAUSED",
        storedConnectionStatus: "online",
        lastHeartbeatAt: staleIso,
        examStatus: "active",
        nowMs: baseNow,
      })
    ).toEqual({ effectiveStatus: "PAUSED", connectionStatus: "offline" });
  });
});
