import { z } from "zod";

export const commitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const commitStatusSchema = z.enum(["success", "failure", "error", "pending", "warning", "unknown", "none", "unavailable"]);
export type CommitStatus = z.infer<typeof commitStatusSchema>;

const source = z.object({ connectionId: z.uuid(), sourceGeneration: z.number().int().positive() });
const issueUrl = z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
  const url = URL.parse(value);
  return url && !url.username && !url.password && !url.search && !url.hash && /\/issues\/[1-9]\d*\/?$/.test(url.pathname);
}, "Enter a Sentry or GlitchTip issue URL without credentials, query, or fragment");

export const createDeliveryIssueSchema = source.extend({
  issueUrl,
  target: z.union([z.object({ commit: commitShaSchema }), z.object({ tag: z.string().min(1).max(255).regex(/^[\w-][\w./+-]*$/).refine(tag => !tag.split("/").some(part => !part || part === "." || part === "..")) })]),
});
export const deliveryIssueSchema = source.extend({
  id: z.uuid(), repository: z.string(), revision: commitShaSchema, tag: z.string().nullable(), issueUrl,
});
export type DeliveryIssue = z.infer<typeof deliveryIssueSchema>;
export const deliveryPullRequestsSchema = z.object({
  repositoryFullName: z.string().nullable(), repositoryUrl: z.string().nullable(),
  pullRequests: z.array(z.object({
    number: z.number(), title: z.string(), body: z.string(), state: z.string(), headRef: z.string(), headSha: z.string().nullable(),
    baseRef: z.string(), url: z.string(), createdAt: z.string(), updatedAt: z.string(),
    mergeSha: commitShaSchema.nullable().optional(), commitStatus: commitStatusSchema.optional(),
  })),
  delivery: z.object({ source: source.nullable(), issueLinks: z.array(deliveryIssueSchema), unavailable: z.boolean() }).optional(),
});
export type DeliveryPullRequests = z.infer<typeof deliveryPullRequestsSchema>;
