// Supabase Edge Function: approve-student-resume
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { corsHeaders } from "../_shared/cors.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: "Invalid session" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { attempt_id, reason } = await req.json();
    if (!reason || String(reason).trim().length < 3) {
      return new Response(JSON.stringify({ error: "Alasan wajib diisi" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: profile } = await admin
      .from("profiles")
      .select("id, role, school_id, is_active, status")
      .eq("id", user.id)
      .single();

    if (
      !profile ||
      !profile.is_active ||
      profile.status !== "active" ||
      !["supervisor", "school_admin", "super_admin"].includes(profile.role)
    ) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: attempt } = await admin
      .from("exam_attempts")
      .select("*")
      .eq("id", attempt_id)
      .single();

    if (!attempt) {
      return new Response(JSON.stringify({ error: "Attempt tidak ditemukan" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (profile.role !== "super_admin" && attempt.school_id !== profile.school_id) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (["SUBMITTED", "TERMINATED"].includes(attempt.status)) {
      return new Response(
        JSON.stringify({ error: "Ujian peserta ini sudah selesai atau dihentikan." }),
        {
          status: 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    if (profile.role === "supervisor") {
      let query = admin
        .from("exam_supervisors")
        .select("id, session_id, can_approve_resume")
        .eq("exam_id", attempt.exam_id)
        .eq("supervisor_id", user.id)
        .eq("status", "assigned");

      if (attempt.session_id) {
        query = query.or(`session_id.eq.${attempt.session_id},session_id.is.null`);
      }

      const { data: assignments } = await query;
      const matched = (assignments || []).find((a) => a.can_approve_resume);

      if (!matched) {
        return new Response(JSON.stringify({ error: "Tidak ditugaskan untuk izin lanjutkan" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const pausedMs = attempt.paused_at ? new Date(attempt.paused_at).getTime() : NaN;
    const deadlineMs = attempt.deadline_at ? new Date(attempt.deadline_at).getTime() : NaN;
    const pauseDurationMs = Number.isFinite(pausedMs) ? Math.max(0, nowMs - pausedMs) : 0;
    const extendedDeadlineAt =
      Number.isFinite(deadlineMs) && pauseDurationMs > 0
        ? new Date(deadlineMs + pauseDurationMs).toISOString()
        : attempt.deadline_at;

    const { data: updated, error: updateErr } = await admin
      .from("exam_attempts")
      .update({
        status: "RESUMED",
        paused_at: null,
        deadline_at: extendedDeadlineAt,
        violations_since_last_resume: 0,
        last_resumed_at: nowIso,
        server_timestamp: nowIso,
        updated_by: user.id,
      })
      .eq("id", attempt.id)
      .not("status", "in", "(SUBMITTED,TERMINATED)")
      .select("*")
      .single();

    if (updateErr || !updated) {
      return new Response(JSON.stringify({ error: "Status attempt berubah, gagal melanjutkan." }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    await admin.from("supervisor_actions").insert({
      school_id: attempt.school_id,
      exam_id: attempt.exam_id,
      session_id: attempt.session_id,
      attempt_id: attempt.id,
      student_id: attempt.student_id,
      supervisor_id: user.id,
      action_type: "RESUME_APPROVED",
      status_before: attempt.status,
      status_after: "RESUMED",
      reason: String(reason).trim(),
    });

    return new Response(JSON.stringify({ ok: true, attempt: updated }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
