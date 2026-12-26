import { z } from "zod";

/** Server-action argument schemas: client-supplied values are never trusted (a server action is a public POST endpoint). */
export const idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const reviewDecisionSchema = z.enum(["approve", "reject"]);
export const reviewCandidateSchema = z.object({ candidateId: idSchema, decision: reviewDecisionSchema });
export const bulkApproveSchema = z.object({ minScore: z.number().finite().min(0.85).max(1) });
export const manualLocationSchema = z.object({
  projectId: idSchema,
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  evidence: z.string().trim().min(5, "Describe the evidence for this location (site plan, site visit, developer document…).").max(1000),
});
export const clearLocationSchema = z.object({ projectId: idSchema, reason: z.string().trim().min(1, "Give a reason for clearing the location.").max(1000) });

/** First zod issue message, for an action result. */
export function issueMessage(e: z.ZodError): string {
  return e.issues[0]?.message ?? "Invalid input.";
}
