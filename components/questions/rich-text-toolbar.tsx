"use client";

import React, { useRef, useState } from "react";
import {
  Bold,
  Eye,
  EyeOff,
  Italic,
  List,
  Sigma,
  Subscript,
  Superscript,
  Table2,
  Underline,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { MathRichContent } from "@/components/exam/math-content";

interface QuestionRichTextEditorProps {
  id?: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  rows?: number;
  required?: boolean;
}

export function QuestionRichTextEditor({
  id,
  label,
  value,
  onChange,
  placeholder,
  rows = 4,
  required = false,
}: QuestionRichTextEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  function wrapOrInsert(prefix: string, suffix: string, fallbackText = "") {
    const el = textareaRef.current;
    if (!el) {
      onChange(`${value}${prefix}${fallbackText}${suffix}`);
      return;
    }

    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const selected = value.slice(start, end) || fallbackText;
    const updated = `${value.slice(0, start)}${prefix}${selected}${suffix}${value.slice(end)}`;
    onChange(updated);

    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + prefix.length;
      const cursorEnd = cursorStart + selected.length;
      el.setSelectionRange(cursorStart, cursorEnd);
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Button
          type="button"
          size="sm"
          variant={showPreview ? "secondary" : "outline"}
          className="h-7 px-2.5 text-xs"
          onClick={() => setShowPreview((prev) => !prev)}
        >
          {showPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {showPreview ? "Tutup Pratinjau" : "Pratinjau Soal"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-t-lg border border-b-0 border-slate-300 bg-slate-50 px-2 py-1.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Tebal (<b>...</b>)"
          onClick={() => wrapOrInsert("<b>", "</b>", "teks tebal")}
        >
          <Bold className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Miring (<i>...</i>)"
          onClick={() => wrapOrInsert("<i>", "</i>", "teks miring")}
        >
          <Italic className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Garis Bawah (<u>...</u>)"
          onClick={() => wrapOrInsert("<u>", "</u>", "garis bawah")}
        >
          <Underline className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Subskrip (<sub>...</sub>)"
          onClick={() => wrapOrInsert("<sub>", "</sub>", "2")}
        >
          <Subscript className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Superskrip (<sup>...</sup>)"
          onClick={() => wrapOrInsert("<sup>", "</sup>", "2")}
        >
          <Superscript className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Daftar Poin (<ul><li>...)"
          onClick={() => wrapOrInsert("<ul>\n  <li>", "</li>\n  <li>Poin 2</li>\n</ul>", "Poin 1")}
        >
          <List className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          title="Sisipkan Tabel"
          onClick={() =>
            wrapOrInsert(
              "<table><thead><tr><th>Kolom 1</th><th>Kolom 2</th></tr></thead><tbody><tr><td>",
              "</td><td>Data 2</td></tr></tbody></table>",
              "Data 1"
            )
          }
        >
          <Table2 className="h-3.5 w-3.5" />
        </Button>

        <span className="mx-1 h-4 w-px bg-slate-300" />

        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs font-mono"
          title="Sisipkan Rumus Inline ($...$)"
          onClick={() => wrapOrInsert("$", "$", "x^2 + y^2 = r^2")}
        >
          <Sigma className="mr-1 h-3.5 w-3.5" /> $...$
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs font-mono"
          title="Sisipkan Pecahan KaTeX"
          onClick={() => wrapOrInsert("$\\frac{", "}{b}$", "a")}
        >
          a/b
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs font-mono"
          title="Sisipkan Akar KaTeX"
          onClick={() => wrapOrInsert("$\\sqrt{", "}$", "x")}
        >
          √x
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs font-mono"
          title="Sisipkan Rumus Blok ($$...$$)"
          onClick={() => wrapOrInsert("\n$$\n", "\n$$\n", "\\sum_{i=1}^{n} x_i")}
        >
          $$...$$
        </Button>
      </div>

      <Textarea
        ref={textareaRef}
        id={id}
        required={required}
        rows={rows}
        placeholder={placeholder}
        className="rounded-t-none font-mono text-xs sm:text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />

      {showPreview && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3">
          <p className="mb-1.5 text-[11px] font-semibold text-blue-900 uppercase">
            Pratinjau Tampilan Siswa (HTML Disanitasi + KaTeX)
          </p>
          {value.trim() ? (
            <MathRichContent html={value} className="rounded-md bg-white p-3 text-sm shadow-xs" />
          ) : (
            <p className="text-xs text-slate-400 italic">Belum ada teks pertanyaan.</p>
          )}
        </div>
      )}
    </div>
  );
}
