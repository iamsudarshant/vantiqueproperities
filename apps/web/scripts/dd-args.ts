/** Tiny CLI helpers shared by the dd-* scripts (flags are fixed tokens from the job allowlist or the shell). */
export const flag = (name: string) => process.argv.includes(`--${name}`);

export function opt(name: string): string | null {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
}

export function ids(name: string): number[] {
  const v = opt(name);
  return v ? v.split(/[.,]/).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
}

export async function run(main: () => Promise<void>) {
  try {
    const db = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).pathname.slice(1) : "(unset)";
    console.log(`[dd] database: ${db}`);
    await main();
  } catch (e) {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    process.exitCode = 1;
  } finally {
    const { pool } = await import("../src/lib/db");
    await pool().end().catch(() => {});
  }
}
