/** An AbortSignal that fires when `signal` aborts or after `ms` (browser request timeout, 2026-12-27). */
export function withTimeout(signal: AbortSignal, ms = 20_000): AbortSignal {
  if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  return signal;
}
