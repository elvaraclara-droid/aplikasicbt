import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  buildAccountImportTemplateBuffer,
  inferGradeLevelFromClassName,
  normalizeClassCompactKey,
  normalizeClassLookupKey,
  normalizeImportGender,
  normalizeImportRole,
  parseAccountsFromCsv,
  parseAccountsFromXlsx,
  validateCustomImportPassword,
} from "@/lib/users/excel-template";

describe("Excel Multi-Role Account Template & Import Parser", () => {
  it("normalizes roles, genders, and custom password rules accurately", () => {
    expect(normalizeImportRole("")).toBe("student");
    expect(normalizeImportRole("Siswa")).toBe("student");
    expect(normalizeImportRole("GURU")).toBe("teacher");
    expect(normalizeImportRole("Pengawas")).toBe("supervisor");
    expect(normalizeImportRole("super_admin")).toBeNull();

    expect(normalizeImportGender("P")).toBe("P");
    expect(normalizeImportGender("Perempuan")).toBe("P");
    expect(normalizeImportGender("L")).toBe("L");

    expect(validateCustomImportPassword(null)).toEqual({ valid: true });
    expect(validateCustomImportPassword("00123456")).toEqual({ valid: true });
    expect(validateCustomImportPassword("12345").valid).toBe(false);
  });

  it("generates an Excel template with live school codes and parses Siswa, Guru, and Pengawas with passwords", async () => {
    const templateBuf = await buildAccountImportTemplateBuffer({
      schoolName: "SMPN 7 DUAMPANUA",
      classes: [{ code: "IX-A", name: "Kelas IX A" }],
      subjects: [{ code: "MTK-9", name: "Matematika IX" }],
    });

    const wb = new ExcelJS.Workbook();
    // @ts-expect-error ExcelJS accepts Node Buffer
    await wb.xlsx.load(templateBuf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Template Akun",
      "Petunjuk & Kode",
    ]);

    const sheet = wb.getWorksheet("Template Akun")!;
    // Admin fills: 1 Siswa with custom numeric password preserving leading zero, 1 Guru with subject_code, 1 Pengawas with blank password
    sheet.addRow(["siswa", "20260101", "00123456", "Ahmad Fauzan", "20260101", "0099887766", "IX-A", "L", "", "", "", "08123456789"]);
    sheet.addRow(["guru", "guru.mtk", "GuruSmpn7!", "Budi Santoso, S.Pd", "", "", "", "L", "198501012010", "MTK-9", "budi@sch.id", ""]);
    sheet.addRow(["pengawas", "pengawas.1", "", "Siti Aminah", "", "", "", "P", "", "", "", ""]);

    const editedBuf = await wb.xlsx.writeBuffer();
    const parsed = await parseAccountsFromXlsx(editedBuf);

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      role: "student",
      username: "20260101",
      password: "00123456",
      nis: "20260101",
      class_code: "IX-A",
      gender: "L",
    });
    expect(parsed[1]).toMatchObject({
      role: "teacher",
      username: "guru.mtk",
      password: "GuruSmpn7!",
      full_name: "Budi Santoso, S.Pd",
      nip: "198501012010",
      subject_codes: ["MTK-9"],
    });
    expect(parsed[2]).toMatchObject({
      role: "supervisor",
      username: "pengawas.1",
      password: null,
      full_name: "Siti Aminah",
      gender: "P",
    });
  });

  it("parses quoted CSV rows and keeps legacy student-only CSV files compatible", () => {
    const csv = [
      "username,full_name,nis,class_code,gender,password",
      '20260102,"Siti Nurhaliza, A.Md",20260102,X-IPA-1,P,Pass2026',
    ].join("\n");

    const parsed = parseAccountsFromCsv(csv);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      role: "student",
      username: "20260102",
      full_name: "Siti Nurhaliza, A.Md",
      password: "Pass2026",
      gender: "P",
    });
  });

  it("normalizes class labels, aliases, and infers grade levels accurately", () => {
    expect(normalizeClassLookupKey("  xii   ipa  1 ")).toBe("XII IPA 1");
    expect(normalizeClassCompactKey("XII-1")).toBe("XII1");
    expect(normalizeClassCompactKey("XII 1")).toBe("XII1");
    expect(normalizeClassCompactKey("X-IPA.2")).toBe("XIPA2");

    expect(inferGradeLevelFromClassName("XII 1")).toBe("XII");
    expect(inferGradeLevelFromClassName("XI IPA 2")).toBe("XI");
    expect(inferGradeLevelFromClassName("X-MIPA-1")).toBe("X");
    expect(inferGradeLevelFromClassName("IX A")).toBe("IX");
    expect(inferGradeLevelFromClassName("VIII-B")).toBe("VIII");
    expect(inferGradeLevelFromClassName("12 IPS 3")).toBe("12");
    expect(inferGradeLevelFromClassName("10A")).toBe("10");

    const csv = [
      "username,full_name,nis,Nama Kelas,password",
      "20260999,Nabila Putri,20260999,XII 2,Pass1234",
    ].join("\n");
    const parsed = parseAccountsFromCsv(csv);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].class_code).toBe("XII 2");
  });
});
