"use client";

import React, { useMemo } from "react";
import katex from "katex";
import { replaceMathDelimiters } from "@/lib/exam/math-scan";
import { sanitizeRichHtml } from "@/lib/security/html-sanitizer";
import { cn } from "@/lib/utils";

function renderMathInlineAndBlock(html: string): string {
  const safeHtml = sanitizeRichHtml(html);

  return replaceMathDelimiters(safeHtml, (expr, displayMode) => {
    try {
      return katex.renderToString(expr, {
        displayMode,
        throwOnError: false,
      });
    } catch {
      return expr;
    }
  });
}

export function MathRichContent({
  html,
  className,
}: {
  html: string;
  className?: string;
}) {
  const renderedHtml = useMemo(() => renderMathInlineAndBlock(html), [html]);

  return (
    <div
      className={cn("cbt-rich-content prose-sm max-w-none leading-relaxed text-slate-800", className)}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
}
