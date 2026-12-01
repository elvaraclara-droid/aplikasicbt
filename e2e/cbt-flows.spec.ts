import { test, expect } from "@playwright/test";

test.describe("CBT SMART EXAM — End-to-End Security, UI & Flows", () => {
  test("serves strict CSP and security headers plus clean health endpoint", async ({ request }) => {
    const loginRes = await request.get("/login");
    expect(loginRes.status()).toBe(200);
    const headers = loginRes.headers();
    expect(headers["content-security-policy"]).toContain("default-src 'self'");
    expect(headers["content-security-policy"]).toContain("object-src 'none'");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");

    const healthRes = await request.get("/api/health");
    expect(healthRes.status()).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.app).toBe("CBT SMART EXAM");
    expect(healthJson).toHaveProperty("supabase");
  });

  test("blocks unauthenticated access to protected pages and API endpoints", async ({
    page,
    request,
  }) => {
    for (const protectedPath of [
      "/student",
      "/teacher",
      "/teacher/documents",
      "/supervisor",
      "/admin",
      "/admin/documents",
      "/super-admin",
    ]) {
      await page.goto(protectedPath);
      await expect(page).toHaveURL(/\/login/);
    }

    const fakeUuid = "00000000-0000-0000-0000-000000000000";
    for (const apiPath of [
      "/api/admin/users",
      "/api/questions",
      `/api/supervisor/monitoring/${fakeUuid}`,
      `/api/results/${fakeUuid}`,
      "/api/documents/print?doc=cards",
      "/api/documents/print?doc=attendance",
      "/api/cron/cleanup-face",
    ]) {
      const res = await request.get(apiPath);
      expect(res.status()).toBe(401);
    }
  });

  test("renders login tabs cleanly on desktop and mobile with CSP compliance and error validation", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");

    // Verify no horizontal overflow on mobile
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);

    // Student login tab validation feedback on invalid login
    await page.fill("#stu-user", "siswa_tidak_ada_e2e");
    await page.fill("#stu-pass", "PasswordSalah123");
    await page.fill("#stu-token", "INVALID9");
    await page.click('button[type="submit"]');

    await expect(page.locator("div.text-rose-700")).toBeVisible({ timeout: 10_000 });

    // Switch to Staff login tab and test error validation
    await page.getByRole("button", { name: "Admin / Guru / Pengawas" }).click();
    await expect(page.locator("#staff-id")).toBeVisible();
    await page.fill("#staff-id", "admin_tidak_ada_e2e");
    await page.fill("#staff-pass", "PasswordSalah123");
    await page.click('button[type="submit"]');

    await expect(page.locator("div.text-rose-700")).toBeVisible({ timeout: 10_000 });
    expect(pageErrors).toEqual([]);
  });

  test("completes authenticated student exam flow when E2E credentials are provided", async ({
    page,
  }) => {
    const username = process.env.E2E_STUDENT_USERNAME;
    const password = process.env.E2E_STUDENT_PASSWORD;
    const token = process.env.E2E_EXAM_TOKEN;

    test.skip(
      !username || !password || !token,
      "Set E2E_STUDENT_USERNAME, E2E_STUDENT_PASSWORD, and E2E_EXAM_TOKEN to run full authenticated exam flow"
    );

    await page.goto("/login");
    await page.fill("#stu-user", username!);
    await page.fill("#stu-pass", password!);
    await page.fill("#stu-token", token!);
    await page.click('button[type="submit"]');

    await page.waitForURL(/\/(student|exam)/, { timeout: 15_000 });
    if (!page.url().includes("/exam/")) {
      const startBtn = page.getByRole("button", { name: /Masuk|Lanjutkan|Verifikasi/i }).first();
      if (await startBtn.isVisible()) {
        await startBtn.click();
      }
      await page.waitForURL(/\/exam\//, { timeout: 15_000 });
    }

    await expect(page.locator("header")).toBeVisible();
    await expect(page.getByText(/Soal No\. 1/i)).toBeVisible({ timeout: 15_000 });
  });
});
