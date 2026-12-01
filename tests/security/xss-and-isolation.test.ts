import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { sanitizeRichHtml } from "@/lib/security/html-sanitizer";
import { sanitizeAuditMetadata } from "@/lib/security/audit-sanitizer";
import { sanitizeCsvCell, sanitizeSpreadsheetValue } from "@/lib/security/csv";

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) results.push(full);
  }
  return results;
}

describe("Security Controls: XSS, Secret Isolation & Answer Key Protection", () => {
  it("strips dangerous XSS, mXSS, encoded URI, and SVG payloads while keeping safe question HTML", () => {
    const payload =
      '<p>Hitung hasil:</p><script>if (1 < 2) alert(1)</script><img src="x" onerror="fetch(\'evil\')" /><a href="&#x6A;avascript:alert(2)">link</a><a href="data:image/svg+xml,<svg onload=alert(3)>">svg</a><table><tr><th>A</th></tr><tr><td>1</td></tr></table>';
    const sanitized = sanitizeRichHtml(payload);
    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("<svg");
    expect(sanitized).not.toContain("onerror");
    expect(sanitized.toLowerCase()).not.toContain("javascript:");
    expect(sanitized.toLowerCase()).not.toContain("data:image/svg+xml");
    expect(sanitized).toContain("<p>Hitung hasil:</p>");
    expect(sanitized).toContain("<table>");

    const nestedMxss = sanitizeRichHtml("<scr<svg>ipt>alert(9)</script>");
    expect(nestedMxss.toLowerCase()).not.toContain("<script");
    expect(nestedMxss.toLowerCase()).not.toContain("<svg");
  });

  it("neutralizes spreadsheet formula injection in CSV and XLSX exports", () => {
    expect(sanitizeSpreadsheetValue("=1+1")).toBe("'=1+1");
    expect(sanitizeSpreadsheetValue("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(sanitizeSpreadsheetValue("-1+2")).toBe("'-1+2");
    expect(sanitizeSpreadsheetValue("@cmd")).toBe("'@cmd");
    expect(sanitizeSpreadsheetValue("\t=cmd")).toBe("'\t=cmd");
    expect(sanitizeCsvCell('=HYPERLINK("https://evil.example","klik")')).toBe(
      '"\'=HYPERLINK(""https://evil.example"",""klik"")"'
    );
  });

  it("keeps 0012 scaling/security RPCs restricted to service_role", () => {
    const sql0012 = fs.readFileSync(
      path.join(process.cwd(), "supabase", "migrations", "0012_security_integrity_and_scaling.sql"),
      "utf8"
    );
    expect(sql0012).toContain("REVOKE ALL ON FUNCTION public.claim_exam_token_use");
    expect(sql0012).toContain("REVOKE ALL ON FUNCTION public.record_security_violation_atomic");
    expect(sql0012).toContain("REVOKE ALL ON FUNCTION public.get_exam_answered_counts");
    expect(sql0012).toContain("REVOKE ALL ON FUNCTION public.get_exam_item_analysis");
  });

  it("configures strict Content-Security-Policy and security headers in next.config.ts", () => {
    const nextCfg = fs.readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
    expect(nextCfg).toContain("Content-Security-Policy");
    expect(nextCfg).toContain("object-src 'none'");
    expect(nextCfg).toContain("frame-ancestors 'none'");
    expect(nextCfg).toContain("X-Frame-Options");
  });

  it("redacts sensitive keys in audit metadata", () => {
    const cleaned = sanitizeAuditMetadata({
      username: "siswa1",
      password: "secret-password",
      rawToken: "AB12CD34",
      nested: { service_role_key: "eyJ..." },
    });
    expect(cleaned.username).toBe("siswa1");
    expect(cleaned.password).toBe("[REDACTED]");
    expect(cleaned.rawToken).toBe("[REDACTED]");
    expect((cleaned.nested as Record<string, unknown>).service_role_key).toBe("[REDACTED]");
  });

  it("never exposes SUPABASE_SERVICE_ROLE_KEY or admin client in browser components", () => {
    const root = process.cwd();
    const clientDirs = [
      path.join(root, "components"),
      path.join(root, "hooks"),
      path.join(root, "app", "exam"),
      path.join(root, "app", "(auth)"),
    ];
    for (const dir of clientDirs) {
      for (const file of walkFiles(dir)) {
        const content = fs.readFileSync(file, "utf8");
        expect(content).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
        expect(content).not.toContain("lib/supabase/admin");
        expect(content).not.toContain("is_correct");
      }
    }
  });

  it("ensures student question payload service never queries answer key columns", () => {
    const serviceFile = path.join(process.cwd(), "services", "exam-attempt.service.ts");
    const content = fs.readFileSync(serviceFile, "utf8");
    const fnStart = content.indexOf("getSanitizedExamPayload");
    const fnEnd = content.indexOf("export async function submitStudentAttempt");
    const fnSection = content
      .slice(fnStart, fnEnd)
      .replace(/\/\/.*$/gm, "");
    expect(fnSection).not.toContain("is_correct");
    expect(fnSection).not.toContain("is_true");
    expect(fnSection).not.toContain("explanation_html");
  });
});
