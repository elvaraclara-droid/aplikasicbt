import { redirect } from "next/navigation";
import { BarChart3, Building, ClipboardList, LayoutDashboard, Printer, Users } from "lucide-react";
import { getAuthenticatedContext, getRoleHomePath } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadSchoolBranding } from "@/lib/schools/logo";
import { DashboardShell } from "@/components/layout/dashboard-shell";

export default async function SchoolAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getAuthenticatedContext();
  if (!ctx) redirect("/login");
  if (ctx.profile.role !== "school_admin") {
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
          href: "/admin",
          label: "Dashboard Sekolah",
          icon: <LayoutDashboard className="h-4 w-4" />,
        },
        {
          href: "/admin/school",
          label: "Data Sekolah & Akademik",
          icon: <Building className="h-4 w-4" />,
        },
        {
          href: "/admin/users",
          label: "Siswa, Guru & Pengawas",
          icon: <Users className="h-4 w-4" />,
        },
        {
          href: "/admin/exams",
          label: "Ujian, Token & Audit",
          icon: <ClipboardList className="h-4 w-4" />,
        },
        {
          href: "/admin/documents",
          label: "Kartu & Absen",
          icon: <Printer className="h-4 w-4" />,
        },
        {
          href: "/admin/results",
          label: "Hasil Ujian",
          icon: <BarChart3 className="h-4 w-4" />,
        },
      ]}
    >
      {children}
    </DashboardShell>
  );
}
