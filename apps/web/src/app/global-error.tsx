"use client"; // Replaces the root layout when it fails: own <html>/<body>, no global CSS.

import { useEffect } from "react";
import { reportClientError } from "@/lib/errors/report-client";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    reportClientError(error, error.digest);
  }, [error]);
  return (
    <html lang="en-IN">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", background: "#f6f2ea", color: "#1b2333" }}>
        <title>Something went wrong · Vantique Properties</title>
        <main style={{ maxWidth: 520, margin: "0 auto", padding: "96px 16px", textAlign: "center" }}>
          <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ color: "#4a5263", margin: 0 }}>The site could not load. This is usually temporary; please try again.</p>
          {error.digest && <p style={{ color: "#5e6573", fontFamily: "monospace", fontSize: 12 }}>Reference: {error.digest}</p>}
          <p style={{ marginTop: 24 }}>
            <button type="button" onClick={() => retry()} style={{ background: "#1b2333", color: "#fffdf9", border: 0, borderRadius: 8, padding: "10px 18px", fontSize: 15, cursor: "pointer" }}>
              Try again
            </button>
          </p>
        </main>
      </body>
    </html>
  );
}
