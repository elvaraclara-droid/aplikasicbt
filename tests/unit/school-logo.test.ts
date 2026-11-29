import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  fitInsideBox,
  readImageDimensions,
  validateSchoolLogoBytes,
} from "@/lib/schools/logo";
import { buildQuestionTemplateDocxBuffer } from "@/lib/questions/docx-template";
import { parseQuestionsFromDocxBuffer } from "@/lib/questions/docx-parser";

describe("School Logo Validation & Template Kop Integration", () => {
  it("accepts PNG and JPEG magic bytes and rejects SVG/HTML scripts", () => {
    const pngPath = path.join(process.cwd(), "public", "icons", "icon-192.png");
    const pngBuf = fs.readFileSync(pngPath);
    const pngValid = validateSchoolLogoBytes(pngBuf);
    expect(pngValid).toEqual({
      type: "png",
      contentType: "image/png",
      ext: "png",
    });

    const dims = readImageDimensions(pngBuf, "png");
    expect(dims).toEqual({ width: 192, height: 192 });

    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    expect(validateSchoolLogoBytes(jpegHeader)).toEqual({
      type: "jpg",
      contentType: "image/jpeg",
      ext: "jpg",
    });

    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(validateSchoolLogoBytes(svgPayload)).toBeNull();
  });

  it("scales non-square dimensions proportionally inside target box", () => {
    expect(fitInsideBox({ width: 400, height: 200 }, 56, 56)).toEqual({
      width: 56,
      height: 28,
    });
    expect(fitInsideBox({ width: 100, height: 200 }, 18, 18)).toEqual({
      width: 9,
      height: 18,
    });
    expect(fitInsideBox(null, 18, 18)).toEqual({ width: 18, height: 18 });
  });

  it("embeds school Kop & logo into DOCX question template without breaking parser", async () => {
    const pngPath = path.join(process.cwd(), "public", "icons", "icon-192.png");
    const pngBuf = fs.readFileSync(pngPath);
    const buffer = await buildQuestionTemplateDocxBuffer({
      name: "SMPN 7 DUAMPANUA",
      code: "SMPN7DPNUA",
      city: "Pinrang",
      logoBuffer: pngBuf,
      logoType: "png",
      logoDimensions: { width: 192, height: 192 },
    });

    expect(buffer.subarray(0, 2).toString("utf8")).toBe("PK");
    const parsed = await parseQuestionsFromDocxBuffer(buffer);
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.questions).toHaveLength(4);
  });
});
