import React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MathRichContent } from "@/components/exam/math-content";
import { QuestionRichTextEditor } from "@/components/questions/rich-text-toolbar";

describe("MathRichContent & Rich Text Toolbar SSR Safety", () => {
  it("sanitizes unsafe scripts and attributes while rendering KaTeX equations", () => {
    const markup = renderToStaticMarkup(
      <MathRichContent html='<p>Jika $x &lt; 10$, maka $x^2$ aman.</p><img src="x" onerror="alert(1)" /><script>alert(2)</script>' />
    );
    expect(markup).not.toContain("<script");
    expect(markup).not.toContain("onerror");
    expect(markup).toContain("katex");
  });

  it("renders rich text formatting toolbar and preview controls cleanly", () => {
    const markup = renderToStaticMarkup(
      <QuestionRichTextEditor
        id="stem-test"
        label="Pertanyaan Uji"
        value="<b>Hitung</b> $\\frac{1}{2}$"
        onChange={() => undefined}
      />
    );
    expect(markup).toContain("Pratinjau Soal");
    expect(markup).toContain("$$...$$");
    expect(markup).toContain("Pertanyaan Uji");
  });
});
