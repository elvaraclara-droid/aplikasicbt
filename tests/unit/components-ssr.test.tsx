import React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MathRichContent } from "@/components/exam/math-content";

describe("MathRichContent Component SSR Safety & Rendering", () => {
  it("sanitizes unsafe scripts and attributes while rendering KaTeX equations", () => {
    const markup = renderToStaticMarkup(
      <MathRichContent html='<p>Jika $x &lt; 10$, maka $x^2$ aman.</p><img src="x" onerror="alert(1)" /><script>alert(2)</script>' />
    );
    expect(markup).not.toContain("<script");
    expect(markup).not.toContain("onerror");
    expect(markup).toContain("katex");
  });
});
