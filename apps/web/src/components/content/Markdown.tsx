import Link from "next/link";
import type { ReactNode } from "react";
import { headingId, parseMarkdown, type Block, type Inline } from "@/lib/content/markdown";

/**
 * Renders Markdown as React elements via the safe parser in lib/content/markdown.ts. No dangerouslySetInnerHTML:
 * any HTML in the source is displayed as text. External links open normally with rel="nofollow noopener noreferrer".
 */
const linkCls = "font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:text-accent-strong hover:decoration-current";

function inline(nodes: Inline[], key = "i"): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}-${i}`;
    switch (n.type) {
      case "text": return n.text;
      case "br": return <br key={k} />;
      case "code": return <code key={k} className="rounded-sm bg-surface-3 px-1 py-0.5 font-mono text-[0.9em] text-ink">{n.text}</code>;
      case "strong": return <strong key={k} className="font-semibold text-ink">{inline(n.children, k)}</strong>;
      case "em": return <em key={k}>{inline(n.children, k)}</em>;
      case "link":
        return n.external
          ? <a key={k} href={n.href} rel="nofollow noopener noreferrer" className={linkCls}>{inline(n.children, k)}</a>
          : n.href.startsWith("/")
            ? <Link key={k} href={n.href} className={linkCls}>{inline(n.children, k)}</Link>
            : <a key={k} href={n.href} className={linkCls}>{inline(n.children, k)}</a>;
    }
  });
}

function blocks(bs: Block[], key = "b"): ReactNode[] {
  return bs.map((b, i) => {
    const k = `${key}-${i}`;
    switch (b.type) {
      case "heading": {
        const H = `h${b.level}` as "h2" | "h3" | "h4";
        const cls = b.level === 2 ? "mt-10 font-display text-2xl font-semibold tracking-tight text-ink" : b.level === 3 ? "mt-8 font-display text-xl font-semibold text-ink" : "mt-6 text-base font-semibold text-ink";
        return <H key={k} id={b.level <= 3 ? headingId(b.children) : undefined} className={`scroll-mt-24 ${cls}`}>{inline(b.children, k)}</H>;
      }
      case "paragraph": return <p key={k} className="mt-4">{inline(b.children, k)}</p>;
      case "list": {
        const L = b.ordered ? "ol" : "ul";
        return (
          <L key={k} className={`mt-4 space-y-2 pl-6 ${b.ordered ? "list-decimal" : "list-disc marker:text-accent"}`}>
            {b.items.map((it, j) => <li key={`${k}-${j}`} className="pl-1">{inline(it, `${k}-${j}`)}</li>)}
          </L>
        );
      }
      case "quote": return <blockquote key={k} className="mt-5 border-l-2 border-accent bg-surface-2 px-4 py-1 pb-4 text-ink-2">{blocks(b.blocks, k)}</blockquote>;
      case "code": return <pre key={k} className="mt-4 overflow-x-auto rounded-md bg-surface-3 p-3 font-mono text-sm text-ink"><code>{b.text}</code></pre>;
      case "image":
        return (
          <figure key={k} className="mt-8">
            {/* eslint-disable-next-line @next/next/no-img-element -- author-chosen image; storage may be local or S3 */}
            <img src={b.src} alt={b.alt} loading="lazy" decoding="async" className="w-full rounded-lg border border-line" />
            {b.caption && <figcaption className="mt-2 text-sm text-ink-3">{b.caption}</figcaption>}
          </figure>
        );
      case "table":
        return (
          <div key={k} className="mt-6 overflow-x-auto rounded-lg border border-line" role="region" aria-label="Table" tabIndex={0}>
            <table className="w-full border-collapse text-sm tabular-nums">
              <thead className="bg-surface-2 text-ink"><tr>{b.head.map((c, j) => <th key={j} scope="col" style={{ textAlign: b.align[j] }} className="px-3 py-2.5 font-semibold">{inline(c, `${k}-h${j}`)}</th>)}</tr></thead>
              <tbody>{b.rows.map((r, j) => <tr key={j} className="border-t border-line">{r.map((c, m) => <td key={m} style={{ textAlign: b.align[m] }} className="px-3 py-2.5 align-top">{inline(c, `${k}-${j}-${m}`)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        );
      case "hr": return <hr key={k} className="mt-8 border-line" />;
    }
  });
}

export function Markdown({ source, className = "" }: { source: string; className?: string }) {
  return <div className={`text-[15px] leading-relaxed text-ink-2 md:text-base [&>*:first-child]:mt-0 ${className}`} data-markdown>{blocks(parseMarkdown(source))}</div>;
}
