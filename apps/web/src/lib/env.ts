import "server-only";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "DATABASE_URL must start with postgres://"),
  /** TLS to PostgreSQL: unset = none (same host / private network), "require" = encrypted, "verify" = encrypted + CA check. */
  DATABASE_SSL: z.enum(["require", "verify"]).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  NEXT_PUBLIC_SITE_URL: z.string().url().default("http://localhost:3000"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  ADMIN_EMAILS: z.string().default(""),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  ENQUIRY_NOTIFY_TO: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL: z.string().default("claude-opus-5-5"),
  /**
   * Reverse-proxy addresses/CIDRs whose X-Forwarded-For is trusted (comma separated, e.g. "127.0.0.1,::1").
   * Unset (default) = direct origin, no proxy assumed. Read directly by lib/security/ip.ts (also in the proxy).
   */
  TRUSTED_PROXY: z.string().optional(),
  /** Bearer token that unlocks the detailed /api/health report for external monitors (ignored if under 24 chars). */
  HEALTH_TOKEN: z.string().optional(),
});

export type ServerEnv = z.infer<typeof schema>;

let cached: ServerEnv | null = null;

/** Validated server-side environment. Throws a readable error if required values are missing. */
export function env(): ServerEnv {
  if (cached) return cached;
  const blankToUndefined = Object.fromEntries(
    Object.entries(process.env).map(([k, v]) => [k, v === "" ? undefined : v]),
  );
  const parsed = schema.safeParse(blankToUndefined);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid server environment — ${msg}`);
  }
  cached = parsed.data;
  return cached;
}

export function isSmtpConfigured(e: ServerEnv = env()): boolean {
  return Boolean(e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASS && e.EMAIL_FROM);
}

export function adminEmails(e: ServerEnv = env()): Set<string> {
  return new Set(
    e.ADMIN_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
}
