/**
 * Progress lines for the admin job log (admin_jobs.log_tail): "[dd:<stage>] 45% (9/20) <note>".
 * Printed at most once per percentage point so long runs do not flood the 16 KB tail.
 */
export function progressReporter(stage: string, total: number, log: (s: string) => void = (s) => console.log(s)) {
  let last = -1;
  let done = 0;
  const pct = () => (total <= 0 ? 100 : Math.floor((done / total) * 100));
  log(`[dd:${stage}] 0% (0/${total}) started`);
  return {
    tick(note = "") {
      done++;
      const p = pct();
      if (p !== last || done === total) {
        last = p;
        log(`[dd:${stage}] ${p}% (${done}/${total})${note ? ` ${note}` : ""}`);
      }
    },
    done(summary: unknown) {
      log(`[dd:${stage}] 100% done ${typeof summary === "string" ? summary : JSON.stringify(summary)}`);
    },
  };
}
