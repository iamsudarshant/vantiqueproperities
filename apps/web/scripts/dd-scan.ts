/**
 * Due-diligence stage 1 (discovery): inventory VPapp/projects into source_files (sha256, duplicates, classification).
 *   npm run dd:scan
 */
import { scanProjects } from "../src/lib/dd/inventory";
import { progressReporter } from "../src/lib/dd/progress";
import { run } from "./dd-args";

run(async () => {
  let p: ReturnType<typeof progressReporter> | null = null;
  const sum = await scanProjects({ onStart: (n) => (p = progressReporter("scan", n)), onFile: (rel) => p?.tick(rel.split("/").pop()) });
  if (p) (p as ReturnType<typeof progressReporter>).done(sum);
  else console.log(JSON.stringify(sum));
});
