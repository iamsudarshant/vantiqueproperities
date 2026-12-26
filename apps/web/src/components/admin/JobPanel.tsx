import { hasRole, type SessionUser } from "@/lib/auth";
import { JOB_KINDS, type JobKind } from "@/lib/jobs/kinds";
import { latestJobs } from "@/lib/jobs/store";
import { PHASE_NUMBERS } from "@/lib/pipeline/phases";
import { JobRunButton } from "./JobRunButton";
import { SectionCard } from "./Page";

/** Server component: "Run now" buttons for the collectors behind a page, with status and last run. */
export async function JobPanel({ kinds, user, title = "Run collectors", description }: { kinds: JobKind[]; user: SessionUser; title?: string; description?: string }) {
  const last = await latestJobs(kinds);
  return (
    <SectionCard
      title={title}
      description={description ?? "Long-running jobs run in the background, one at a time per kind, with the collectors' own robots.txt and rate limits. Logs are on the Jobs page."}
    >
      <ul className="space-y-3">
        {kinds.map((k) => {
          const def = JOB_KINDS[k];
          const j = last[k];
          return (
            <li key={k}>
              <JobRunButton
                kind={k}
                label={def.label}
                canRun={hasRole(user, def.role)}
                phases={k === "pipeline.run" ? [...PHASE_NUMBERS] : undefined}
                last={j ? { id: j.id, status: j.status, createdAt: j.createdAt, startedAt: j.startedAt, finishedAt: j.finishedAt } : null}
              />
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
