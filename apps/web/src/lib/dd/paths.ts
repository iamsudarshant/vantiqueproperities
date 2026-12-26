import path from "node:path";

/**
 * Locations of the due-diligence inputs. apps/web is the working directory for scripts, the job runner and Next.
 * DD_PROJECTS_DIR / DD_EXTRACT_DIR override them (tests use temp dirs).
 */
export function repoRoot(): string {
  return path.resolve(process.cwd(), "..", "..");
}
export function projectsRoot(): string {
  return process.env.DD_PROJECTS_DIR ? path.resolve(process.env.DD_PROJECTS_DIR) : path.join(repoRoot(), "projects");
}
export function extractDir(): string {
  return process.env.DD_EXTRACT_DIR ? path.resolve(process.env.DD_EXTRACT_DIR) : path.join(repoRoot(), "data", "projects-extract");
}
/** Resolve a source_files.rel_path to an absolute path, refusing anything that escapes the projects root. */
export function resolveProjectFile(relPath: string): string {
  const root = projectsRoot();
  const abs = path.resolve(root, relPath);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("Path escapes the projects folder.");
  return abs;
}
