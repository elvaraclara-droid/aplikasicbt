import { redirect } from "next/navigation";
import { Eye, LayoutDashboard } from "lucide-react";
import { getAuthenticatedContext, getRoleHomePath } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadSchoolBranding } from "@/lib/schools/logo";
import { DashboardShell } from "@/components/layout/dashboard-shell";

export default async function SupervisorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getAuthenticatedContext();
  if (!ctx) redirect("/login");
  if (!["supervisor", "school_admin"].includes(ctx.profile.role)) {
    redirect(getRoleHomePath(ctx.profile.role));
  }

  const admin = createSupabaseAdminClient();
  const branding = await loadSchoolBranding(admin, ctx.profile.school_id);

  return (
    <DashboardShell
      profile={ctx.profile}
      schoolName={branding?.name ?? null}
      schoolLogoUrl={branding?.logoUrl ?? null}
      navItems={[
        {
          href: "/supervisor",
          label: "Ujian Ditugaskan",
          icon: <LayoutDashboard className="h-4 w-4" />,
        },
        {
          href: "/supervisor",
          label: "Pemantauan Langsung",
          icon: <Eye className="h-4 w-4" />,
        },
      ]}
    >
      {children}
    </DashboardShell>
  );
}
