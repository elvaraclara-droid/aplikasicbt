import { parse, NodeType, HTMLElement, TextNode } from "node-html-parser";

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "del",
  "sub",
  "sup",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "blockquote",
  "pre",
  "code",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "div",
  "span",
  "hr",
  "img",
  "a",
  "audio",
  "video",
  "source",
]);

const STRIP_WITH_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "svg",
  "math",
  "template",
  "textarea",
  "title",
  "meta",
  "base",
  "link",
  "form",
  "input",
  "button",
  "select",
  "option",
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  "*": new Set(["class", "dir", "lang", "title"]),
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "loading"]),
  audio: new Set(["src", "controls"]),
  video: new Set(["src", "controls", "width", "height"]),
  source: new Set(["src", "type"]),
  td: new Set(["colspan", "rowspan", "align"]),
  th: new Set(["colspan", "rowspan", "align", "scope"]),
};

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&newline;/gi, "\n")
    .replace(/&tab;/gi, "\t")
    .replace(/&amp;/gi, "&");
}

function isSafeUrl(raw: string): boolean {
  const decoded = decodeHtmlEntities(raw)
    // Strip ASCII control characters and whitespace commonly used to obfuscate `javascript:`
    .replace(/[\u0000-\u0020\u007f]+/g, "")
    .trim()
    .toLowerCase();

  if (!decoded || decoded === "#") return true;
  if (decoded.startsWith("/") && !decoded.startsWith("//")) return true;
  if (decoded.startsWith("https://") || decoded.startsWith("http://")) return true;
  // Allow safe raster data URIs (explicitly reject data:image/svg+xml and data:text/html)
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(decoded)) {
    return true;
  }
  return false;
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeNode(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const typed = node as { nodeType?: number };
  if (typed.nodeType === NodeType.TEXT_NODE) {
    const textNode = node as TextNode;
    if (textNode.rawText.includes("<") || textNode.rawText.includes(">")) {
      textNode.rawText = textNode.rawText.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }
    return;
  }
  if (typed.nodeType !== NodeType.ELEMENT_NODE) return;

  const el = node as HTMLElement;
  const tag = (el.tagName || "").toLowerCase();
  if (!tag) {
    // Root fragment: recurse children
    for (const child of [...el.childNodes]) {
      sanitizeNode(child);
    }
    return;
  }

  if (STRIP_WITH_CONTENT_TAGS.has(tag)) {
    el.remove();
    return;
  }

  if (!ALLOWED_TAGS.has(tag)) {
    // Unwrap unknown/disallowed formatting tag while keeping sanitized child nodes
    const children = [...el.childNodes];
    for (const child of children) {
      sanitizeNode(child);
    }
    const sanitizedChildren = [...el.childNodes];
    if (sanitizedChildren.length === 0) {
      el.remove();
    } else {
      el.replaceWith(...sanitizedChildren);
    }
    return;
  }

  const globalAllowed = ALLOWED_ATTRS["*"];
  const tagAllowed = ALLOWED_ATTRS[tag];
  const attrs = { ...el.attributes };

  for (const attrKey of Object.keys(attrs)) {
    const lowerKey = attrKey.toLowerCase();
    el.removeAttribute(attrKey);

    if (lowerKey.startsWith("on") || lowerKey === "style" || lowerKey === "srcdoc") {
      continue;
    }

    const isPermitted =
      globalAllowed.has(lowerKey) || Boolean(tagAllowed?.has(lowerKey));
    if (!isPermitted) continue;

    const rawVal = attrs[attrKey] ?? "";
    if (lowerKey === "href" || lowerKey === "src") {
      if (!isSafeUrl(rawVal)) {
        if (lowerKey === "href") {
          el.setAttribute("href", "#");
        }
        continue;
      }
    }

    el.setAttribute(lowerKey, escapeAttrValue(rawVal));
  }

  if (tag === "a") {
    el.setAttribute("rel", "noopener noreferrer");
  }

  for (const child of [...el.childNodes]) {
    sanitizeNode(child);
  }
}

/**
 * DOM-backed strict HTML Allowlist Sanitizer for question stems, options, and statements.
 * Blocks script, svg, iframe, style, event handlers (with/without spaces), nested tags,
 * HTML-entity obfuscated javascript:/vbscript:, and data:image/svg+xml / data:text/html URIs.
 */
export function sanitizeRichHtml(input: string): string {
  if (!input) return "";

  const root = parse(input, {
    comment: false,
    blockTextElements: {
      script: true,
      noscript: true,
      style: true,
      pre: true,
    },
  });

  sanitizeNode(root);
  return root.toString().trim();
}

export function stripHtmlToPlainText(input: string): string {
  return sanitizeRichHtml(input)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
