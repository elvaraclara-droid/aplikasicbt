/**
 * Safari <16.4 compatible scanner for `$ ... $` and `$$ ... $$` LaTeX delimiters.
 * Intentionally avoids RegExp lookbehind (`(?<!\\)`), which throws a SyntaxError
 * in older WebKit engines.
 */

export function decodeBasicMathEntities(expr: string): string {
  return expr
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ");
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findNextUnescapedDelimiter(
  text: string,
  fromIndex: number,
  delimiter: "$" | "$$",
  stopAtNewline: boolean
): number {
  const len = delimiter.length;
  for (let i = fromIndex; i <= text.length - len; i += 1) {
    if (stopAtNewline && text[i] === "\n") {
      return -1;
    }
    if (text.startsWith(delimiter, i) && !isEscapedAt(text, i)) {
      if (delimiter === "$" && text[i + 1] === "$") {
        // Skip block delimiter start when searching for single closing `$`
        i += 1;
        continue;
      }
      return i;
    }
  }
  return -1;
}

export function replaceMathDelimiters(
  input: string,
  renderMath: (expr: string, displayMode: boolean) => string
): string {
  if (!input || !input.includes("$")) return input;

  let output = "";
  let i = 0;

  while (i < input.length) {
    if (input[i] === "$" && !isEscapedAt(input, i)) {
      if (input[i + 1] === "$") {
        const closeIdx = findNextUnescapedDelimiter(input, i + 2, "$$", false);
        if (closeIdx > i + 2) {
          const expr = input.slice(i + 2, closeIdx);
          output += renderMath(decodeBasicMathEntities(expr).trim(), true);
          i = closeIdx + 2;
          continue;
        }
      } else {
        const closeIdx = findNextUnescapedDelimiter(input, i + 1, "$", true);
        if (closeIdx > i + 1) {
          const expr = input.slice(i + 1, closeIdx);
          output += renderMath(decodeBasicMathEntities(expr).trim(), false);
          i = closeIdx + 1;
          continue;
        }
      }
    }

    output += input[i];
    i += 1;
  }

  return output;
}

export function containsMathDelimiters(text: string): boolean {
  if (!text || !text.includes("$")) return false;

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "$" || isEscapedAt(text, i)) continue;
    if (text[i + 1] === "$") {
      const closeIdx = findNextUnescapedDelimiter(text, i + 2, "$$", false);
      if (closeIdx > i + 2) return true;
      i += 1;
    } else {
      const closeIdx = findNextUnescapedDelimiter(text, i + 1, "$", true);
      if (closeIdx > i + 1) return true;
    }
  }

  return false;
}
