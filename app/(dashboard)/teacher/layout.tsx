import { redirect } from "next/navigation";
import { BookOpen, ClipboardList, LayoutDashboard, Printer } from "lucide-react";
import { getAuthenticatedContext, getRoleHomePath } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadSchoolBranding } from "@/lib/schools/logo";
import { DashboardShell } from "@/components/layout/dashboard-shell";

export default async function TeacherLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getAuthenticatedContext();
  if (!ctx) redirect("/login");
  if (!["teacher", "school_admin"].includes(ctx.profile.role)) {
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
          href: "/teacher",
          label: "Dashboard Guru",
          icon: <LayoutDashboard className="h-4 w-4" />,
        },
        {
          href: "/teacher/questions",
          label: "Bank Soal",
          icon: <BookOpen className="h-4 w-4" />,
        },
        {
          href: "/teacher/exams",
          label: "Ujian & Penilaian",
          icon: <ClipboardList className="h-4 w-4" />,
        },
        {
          href: "/teacher/documents",
          label: "Kartu & Absen",
          icon: <Printer className="h-4 w-4" />,
        },
      ]}
    >
      {children}
    </DashboardShell>
  );
}
