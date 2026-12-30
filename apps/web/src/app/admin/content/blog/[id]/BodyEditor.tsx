"use client";

import { useRef, useState, useTransition } from "react";
import { Markdown } from "@/components/content/Markdown";
import { ImageIcon, LinkIcon, ListBullets, ListNumbers, Quotes, Table, TextB, TextHTwo, TextItalic } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { readingMinutes } from "@/lib/content/markdown";
import { uploadPostImageAction } from "../../actions";

const TOOLS = [
  ["Heading", TextHTwo], ["Bold", TextB], ["Italic", TextItalic], ["Link", LinkIcon], ["Bulleted list", ListBullets], ["Numbered list", ListNumbers],
  ["Quote", Quotes], ["Table", Table], ["Image", ImageIcon],
] as const;
type Tool = (typeof TOOLS)[number][0];

/** Body field with a formatting toolbar, image upload and live preview. The textarea stays the form's source of truth. */
export function BodyEditor({ initial, error }: { initial: string; error?: string }) {
  const [text, setText] = useState(initial);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [msg, setMsg] = useState<string | null>(null);
  const [uploading, start] = useTransition();
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  /** Replaces the selection and puts the cursor around the new text. */
  const edit = (fn: (sel: string) => { out: string; from?: number; to?: number }) => {
    const el = ta.current;
    if (!el) return;
    const [a, b] = [el.selectionStart, el.selectionEnd];
    const r = fn(text.slice(a, b));
    setText(text.slice(0, a) + r.out + text.slice(b));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + (r.from ?? r.out.length), a + (r.to ?? r.out.length)); });
  };
  const wrap = (mark: string, placeholder: string) => edit((s) => { const t = s || placeholder; return { out: `${mark}${t}${mark}`, from: mark.length, to: mark.length + t.length }; });
  const prefix = (make: (n: number) => string, placeholder: string) => edit((s) => ({ out: (s || placeholder).split("\n").map((l, i) => make(i) + l).join("\n") }));
  const block = (md: string) => edit((s) => ({ out: `${s}\n\n${md}\n\n` }));

  const upload = (f: File) => {
    setMsg(null);
    start(async () => {
      const fd = new FormData();
      fd.set("image", f);
      const r = await uploadPostImageAction(fd).catch(() => ({ ok: false as const, error: "Upload failed. Try again." }));
      if (r.ok) { block(`![Describe the image](${r.url})`); setMsg("Image added. Replace “Describe the image” with a real description."); } else setMsg(r.error);
    });
  };

  const run = (tool: Tool) => {
    switch (tool) {
      case "Heading": return prefix(() => "# ", "Heading");
      case "Bold": return wrap("**", "bold text");
      case "Italic": return wrap("*", "italic text");
      case "Link": return edit((s) => { const t = s || "link text"; return { out: `[${t}](https://)`, from: t.length + 3, to: t.length + 11 }; });
      case "Bulleted list": return prefix(() => "- ", "First point");
      case "Numbered list": return prefix((n) => `${n + 1}. `, "First step");
      case "Quote": return prefix(() => "> ", "Quoted text");
      case "Table": return block("| Item | Amount |\n|---|---:|\n| First | 100 |\n| Second | 200 |");
      case "Image": return file.current?.click();
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label htmlFor="post-body" className={labelCls}>Body (Markdown)</label>
        <div className="flex gap-1" role="group" aria-label="Editor view">
          {(["write", "preview"] as const).map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)} className={btn({ variant: tab === t ? "primary" : "secondary", size: "sm" })}>{t === "write" ? "Write" : "Preview"}</button>
          ))}
        </div>
      </div>
      <div hidden={tab !== "write"}>
        <div className="mt-2 flex flex-wrap gap-1 rounded-t-md border border-b-0 border-line bg-surface-2 p-1" role="toolbar" aria-label="Formatting">
          {TOOLS.map(([label, Icon]) => (
            <button key={label} type="button" title={label} aria-label={label} disabled={label === "Image" && uploading} onClick={() => run(label)} className="tap inline-flex h-9 w-9 items-center justify-center rounded text-ink-2 hover:bg-surface hover:text-ink disabled:opacity-50"><Icon size={18} aria-hidden /></button>
          ))}
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Upload an image into the post" className="sr-only" tabIndex={-1} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
        </div>
        <textarea ref={ta} id="post-body" name="body" rows={22} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={`post-body-hint${error ? " post-body-err" : ""}`} className={`rounded-t-none font-mono ${inputCls}`} />
      </div>
      {tab === "preview" && <div className="mt-2 rounded-md border border-line bg-surface p-4 md:p-6" data-live-preview>{text.trim() ? <Markdown source={text} /> : <p className="text-sm text-ink-3">Nothing written yet.</p>}</div>}
      <p className="mt-1 text-xs text-ink-2" aria-live="polite">{uploading ? "Uploading image…" : msg}</p>
      <p id="post-body-hint" className="mt-1 text-xs text-ink-2">
        {words.toLocaleString("en-IN")} words, {readingMinutes(text)} min read. HTML is not rendered (it shows as text). Do not include statistics or claims you cannot source.
      </p>
      {error && <p id="post-body-err" className="mt-1 text-xs font-medium text-danger">{error}</p>}
    </div>
  );
}
