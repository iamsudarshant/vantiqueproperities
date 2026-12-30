/**
 * Minimal, safe Markdown parser for blog posts and job descriptions (pure; no HTML output).
 * It produces a small AST that <Markdown> renders as React elements, so raw HTML in the source is always shown as
 * text (React escapes it) and can never execute. Links are kept only for https:, http:, mailto: and site-relative
 * URLs; anything else (javascript:, data:, vbscript:, protocol-relative //…) is rendered as plain text.
 *
 * Supported: # / ## / ### headings (shifted down one level: the page title is the only h1), paragraphs, line breaks
 * (two trailing spaces or a backslash), **bold**, *italic* / _italic_, `code`, [links](https://…), - / * / 1. lists,
 * > blockquotes, --- rules, ``` fenced code blocks, | tables | with a |---| line, and images on a line of their own:
 * ![description](/uploads/… "caption"). Image addresses must be https: or on this site.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; external: boolean; children: Inline[] }
  | { type: "br" };

export type Block =
  | { type: "heading"; level: 2 | 3 | 4; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "quote"; blocks: Block[] }
  | { type: "code"; text: string }
  | { type: "image"; src: string; alt: string; caption: string | null }
  | { type: "table"; head: Inline[][]; rows: Inline[][][]; align: ("left" | "right" | "center")[] }
  | { type: "hr" };

const MAX_INPUT = 200_000;
const MAX_DEPTH = 4;

/** Returns a safe href, or null when the URL must not be linked. */
export function safeHref(raw: string): { href: string; external: boolean } | null {
  const url = raw.trim();
  if (!url || url.length > 2000) return null;
  // Reject whitespace/control characters anywhere (they are used to smuggle "java\nscript:").
  for (const ch of url) if (ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127) return null;
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) return { href: url, external: false };
  if (url.startsWith("#")) return { href: url, external: false };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol === "https:" || u.protocol === "http:") return { href: u.toString(), external: true };
  if (u.protocol === "mailto:") return { href: url, external: false };
  return null;
}

/* ---------------------------------------------------------------- inline */

function pushText(out: Inline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.type === "text") last.text += text;
  else out.push({ type: "text", text });
}

/** Finds the index of the closing bracket matching the "[" at `start` (no nesting across lines). */
function closingBracket(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "\\") { i++; continue; }
    if (s[i] === "[") depth++;
    else if (s[i] === "]" && --depth === 0) return i;
  }
  return -1;
}

/** Index of the ")" matching the "(" at `start` (URLs may contain balanced parentheses). */
function closingParen(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length && s[i] !== "\n"; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    // Backslash escapes, and "\" at end of line = hard break.
    if (c === "\\") {
      const n = src[i + 1];
      if (n === "\n") { out.push({ type: "br" }); i += 2; continue; }
      if (n && /[\\`*_[\]()#>!-]/.test(n)) { pushText(out, n); i += 2; continue; }
      pushText(out, c); i++; continue;
    }
    if (c === "\n") {
      // Two trailing spaces before a newline = hard break; otherwise a soft break (space).
      const last = out[out.length - 1];
      if (last?.type === "text" && / {2,}$/.test(last.text)) {
        last.text = last.text.replace(/ +$/, "");
        out.push({ type: "br" });
      } else pushText(out, " ");
      i++;
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i + 1) { out.push({ type: "code", text: src.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (depth < MAX_DEPTH && (src.startsWith("**", i) || src.startsWith("__", i))) {
      const mark = src.slice(i, i + 2);
      const end = src.indexOf(mark, i + 2);
      if (end > i + 2) { out.push({ type: "strong", children: parseInline(src.slice(i + 2, end), depth + 1) }); i = end + 2; continue; }
    }
    if (depth < MAX_DEPTH && (c === "*" || c === "_") && src[i + 1] && src[i + 1] !== " ") {
      // "_" only opens emphasis at a word boundary (snake_case stays literal).
      if (c === "*" || i === 0 || /[\s([{"']/.test(src[i - 1])) {
        let end = i + 1;
        while ((end = src.indexOf(c, end)) !== -1) {
          if (src[end - 1] !== " " && src[end + 1] !== c && (c === "*" || !/\w/.test(src[end + 1] ?? ""))) break;
          end++;
        }
        if (end > i + 1) { out.push({ type: "em", children: parseInline(src.slice(i + 1, end), depth + 1) }); i = end + 1; continue; }
      }
    }
    if (c === "[" && depth < MAX_DEPTH) {
      const close = closingBracket(src, i);
      if (close > i && src[close + 1] === "(") {
        const end = closingParen(src, close + 1);
        if (end > close + 1) {
          const label = src.slice(i + 1, close);
          const safe = safeHref(src.slice(close + 2, end));
          if (safe) out.push({ type: "link", href: safe.href, external: safe.external, children: parseInline(label, depth + 1) });
          else for (const n of parseInline(label, depth + 1)) {
            if (n.type === "text") pushText(out, n.text);
            else out.push(n);
          }
          i = end + 1;
          continue;
        }
      }
    }
    pushText(out, c);
    i++;
  }
  return out;
}

/* ---------------------------------------------------------------- blocks */

const RE_HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const RE_UL = /^\s{0,3}[-*+]\s+(.*)$/;
const RE_OL = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;
const RE_FENCE = /^\s{0,3}```/;
const RE_IMAGE = /^\s{0,3}!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]*)")?\)\s*$/;
const RE_TABLE_RULE = /^\s{0,3}\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const isTable = (lines: string[], i: number) => lines[i].includes("|") && i + 1 < lines.length && lines[i + 1].includes("|") && RE_TABLE_RULE.test(lines[i + 1]);
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** Image address, or null when it must not be loaded. */
export function safeImageSrc(raw: string): string | null {
  const safe = safeHref(raw);
  return safe && (safe.href.startsWith("/") || safe.href.startsWith("https:")) ? safe.href : null;
}

/** Anchor id of a heading ("What it costs" → "what-it-costs"). */
export function headingId(children: Inline[]): string {
  const t = (xs: Inline[]): string => xs.map((x) => (x.type === "br" ? " " : "text" in x ? x.text : t(x.children))).join("");
  return t(children).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "section";
}

/** Second-level headings, for "In this article". */
export function outline(src: string): { id: string; text: string }[] {
  const t = (xs: Inline[]): string => xs.map((x) => (x.type === "br" ? " " : "text" in x ? x.text : t(x.children))).join("");
  return parseMarkdown(src).flatMap((b) => (b.type === "heading" && b.level <= 3 ? [{ level: b.level, id: headingId(b.children), text: t(b.children) }] : []))
    .filter((h, _, all) => h.level === Math.min(...all.map((x) => x.level))).map(({ id, text }) => ({ id, text }));
}

function parseLines(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (RE_FENCE.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !RE_FENCE.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence (or end)
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }
    const h = line.match(RE_HEADING);
    if (h) {
      blocks.push({ type: "heading", level: Math.min(4, h[1].length + 1) as 2 | 3 | 4, children: parseInline(h[2]) });
      i++;
      continue;
    }
    const img = line.match(RE_IMAGE);
    if (img) {
      const src = safeImageSrc(img[2]);
      blocks.push(src ? { type: "image", src, alt: img[1].trim(), caption: img[3]?.trim() || null } : { type: "paragraph", children: [{ type: "text", text: img[1] }] });
      i++;
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "left") as "left" | "right" | "center");
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const row = cells(lines[i++]);
        rows.push(head.map((_, k) => parseInline(row[k] ?? "")));
      }
      blocks.push({ type: "table", head: head.map((c) => parseInline(c)), rows, align: head.map((_, k) => align[k] ?? "left") });
      continue;
    }
    if (RE_HR.test(line)) { blocks.push({ type: "hr" }); i++; continue; }
    if (RE_QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) body.push(lines[i++].match(RE_QUOTE)![1]);
      blocks.push(depth < MAX_DEPTH ? { type: "quote", blocks: parseLines(body, depth + 1) } : { type: "paragraph", children: parseInline(body.join("\n")) });
      continue;
    }
    const ul = RE_UL.test(line);
    if (ul || RE_OL.test(line)) {
      const re = ul ? RE_UL : RE_OL;
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(re);
        if (m) items.push(m[1]);
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) items[items.length - 1] += `\n${lines[i].trim()}`;
        else break;
        i++;
      }
      blocks.push({ type: "list", ordered: !ul, items: items.map((t) => parseInline(t)) });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length && lines[i].trim() &&
      !RE_HEADING.test(lines[i]) && !RE_HR.test(lines[i]) && !RE_QUOTE.test(lines[i]) && !RE_FENCE.test(lines[i]) &&
      !RE_UL.test(lines[i]) && !RE_OL.test(lines[i]) && !RE_IMAGE.test(lines[i]) && !(para.length > 0 && isTable(lines, i))
    ) para.push(lines[i++]);
    blocks.push({ type: "paragraph", children: parseInline(para.join("\n")) });
  }
  return blocks;
}

export function parseMarkdown(src: string): Block[] {
  const text = (src ?? "").slice(0, MAX_INPUT).replace(/\r\n?/g, "\n");
  return parseLines(text.split("\n"), 0);
}

/** Plain text of a document (excerpts, reading time, search). */
export function markdownToText(src: string): string {
  const inl = (xs: Inline[]): string => xs.map((x) => (x.type === "text" || x.type === "code" ? x.text : x.type === "br" ? " " : inl(x.children))).join("");
  const blk = (bs: Block[]): string[] =>
    bs.flatMap((b) => (b.type === "heading" || b.type === "paragraph" ? [inl(b.children)] : b.type === "list" ? b.items.map(inl) : b.type === "quote" ? blk(b.blocks) : b.type === "table" ? [...b.head.map(inl), ...b.rows.flat().map(inl)] : b.type === "code" ? [b.text] : []));
  return blk(parseMarkdown(src)).join(" ").replace(/\s+/g, " ").trim();
}

/** Reading time in minutes (220 words per minute, at least 1). */
export function readingMinutes(src: string): number {
  const words = markdownToText(src).split(" ").filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}
