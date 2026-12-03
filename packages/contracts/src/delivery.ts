import { z } from "zod";

export const commitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const commitStatusSchema = z.enum(["success", "failure", "error", "pending", "warning", "unknown", "none", "unavailable"]);
export type CommitStatus = z.infer<typeof commitStatusSchema>;

export const deliveryPullRequestsSchema = z.object({
  repositoryFullName: z.string().nullable(), repositoryUrl: z.string().nullable(),
  pullRequests: z.array(z.object({
    number: z.number(), title: z.string(), body: z.string(), state: z.string(), headRef: z.string(), headSha: z.string().nullable(),
    baseRef: z.string(), url: z.string(), createdAt: z.string(), updatedAt: z.string(),
    mergeSha: commitShaSchema.nullable().optional(), commitStatus: commitStatusSchema.optional(),
  })),
  delivery: z.object({ unavailable: z.boolean() }).optional(),
});
export type DeliveryPullRequests = z.infer<typeof deliveryPullRequestsSchema>;
