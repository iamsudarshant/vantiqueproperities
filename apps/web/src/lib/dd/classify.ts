/**
 * File classification (pure): by extension first, then by content - the MahaRERA project-page detector runs on
 * extracted text (OCR text or a transcription payload), never on the file name alone.
 */
import { findRegistrationNo } from "./normalize";

export type FileKind = "image" | "pdf" | "document" | "spreadsheet" | "text" | "archive" | "other";

const KIND_BY_EXT: Record<string, FileKind> = {
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image", ".tif": "image", ".tiff": "image", ".bmp": "image", ".gif": "image", ".heic": "image",
  ".pdf": "pdf",
  ".doc": "document", ".docx": "document", ".odt": "document", ".rtf": "document",
  ".xls": "spreadsheet", ".xlsx": "spreadsheet", ".ods": "spreadsheet", ".csv": "spreadsheet",
  ".txt": "text", ".md": "text", ".json": "text", ".html": "text", ".htm": "text",
  ".zip": "archive", ".rar": "archive", ".7z": "archive", ".tar": "archive", ".gz": "archive",
};

export function kindForExt(ext: string): FileKind {
  return KIND_BY_EXT[ext.toLowerCase()] ?? "other";
}

/** MahaRERA public view id from a file name such as "maharerait…_project_view_35069 (1).png" (informational only). */
export function viewIdFromName(name: string): string | null {
  return /project_view_(\d+)/i.exec(name)?.[1] ?? null;
}

/** True when the text reads like a MahaRERA public project page (several of its section labels, or a P5… number + label). */
const PAGE_LABELS = [
  /registration\s*number/i, /project\s*status/i, /proposed\s*(date\s*of\s*)?completion|original\s*completion/i, /planning\s*authority/i,
  /promoter\s*details|promoter\s*type/i, /land\s*area|layout\s*area/i, /building\s*details/i, /parking/i, /litigation/i, /maharera|rera/i,
  /cts|survey\s*no/i, /financial\s*encumbrance|encumbrance/i,
];

export function detectMahaReraPage(text: string): { isPage: boolean; registrationNo: string | null; score: number } {
  const hits = PAGE_LABELS.filter((re) => re.test(text)).length;
  const reg = findRegistrationNo(text);
  const score = hits + (reg ? 2 : 0);
  return { isPage: score >= 5 || (!!reg && hits >= 3), registrationNo: reg, score };
}

export function classify(kind: FileKind, text: string | null): string {
  if (kind === "archive") return "archive_listed_only";
  if (text == null) return kind === "image" ? "image_unclassified" : `${kind}_unclassified`;
  if (detectMahaReraPage(text).isPage) return kind === "image" ? "maharera_project_page" : `maharera_${kind}`;
  return kind === "image" ? "other_image" : `${kind}_document`;
}
