/** Shared CLI helpers for scripts/pipeline-*.ts. */
import path from "node:path";
import { pathToFileURL } from "node:url";

export function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i >= 0) return process.argv[i + 1] ?? null;
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

export function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]);
    else if (a.startsWith(`${name}=`)) out.push(a.slice(name.length + 1));
  });
  return out;
}

export const flag = (name: string) => process.argv.includes(name);

/** `--adapter <module>` (repeatable): import adapter modules so they call registerAgent(). */
export async function loadCliAdapters(): Promise<string[]> {
  const mods = args("--adapter");
  for (const m of mods) await import(pathToFileURL(path.resolve(m)).href);
  return mods;
}
