import { z } from "zod";
import { workbenchThreadStatusSchema } from "./delivery.js";
import { scheduleRunStatusSchema } from "./schedules.js";
import { sharedDisplayNameSchema } from "./shared-identity.js";

const idSchema = z.string().uuid();

export function workbenchClientTransport({
  protocol,
  hostname,
}: Pick<URL, "protocol" | "hostname">) {
  if (protocol !== "https:" && protocol !== "http:") return null;
  if (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname)
  )
    return "loopback";
  return protocol === "https:" ? "https" : null;
}

export const workspaceAccessTokenScopeSchema = z.enum([
  "workbench:read",
  "workbench:write",
  "workbench:approve",
  "workbench:milestones",
]);

export const milestoneResourceSchema = z.enum(["thread", "run"]);
export const workbenchMilestoneSchema = z.strictObject({
  id: idSchema,
  resource: milestoneResourceSchema,
  resourceId: idSchema,
  state: z.union([workbenchThreadStatusSchema, scheduleRunStatusSchema]),
  time: z.iso.datetime(),
});

export const workspaceAccessTokenScopesSchema = z
  .array(workspaceAccessTokenScopeSchema)
  .min(1, "Select at least one scope")
  .max(3)
  .refine(
    (scopes) => !scopes.includes("workbench:milestones") || scopes.length === 1,
    {
      message: "Use a separate token for milestones",
    },
  )
  .refine((scopes) => new Set(scopes).size === scopes.length, {
    message: "Scopes must be unique",
  });

export const workspaceAccessTokenSchema = z
  .object({
    id: idSchema,
    workspaceId: idSchema,
    userId: idSchema,
    userName: sharedDisplayNameSchema.min(1),
    name: z.string().trim().min(1).max(120),
    tokenPrefix: z.string().min(8).max(24),
    scopes: z.array(workspaceAccessTokenScopeSchema).min(1),
    expiresAt: z.string().datetime().nullable(),
    lastUsedAt: z.string().datetime().nullable(),
    revokedAt: z.string().datetime().nullable(),
    revokedByUserId: idSchema.nullable(),
    createdAt: z.string().datetime(),
  })
  .strict();

export const createWorkspaceAccessTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    scopes: workspaceAccessTokenScopesSchema,
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .strict();

export const createdWorkspaceAccessTokenSchema = z
  .object({
    token: workspaceAccessTokenSchema,
    secret: z.string().min(20),
  })
  .strict();

export type WorkspaceAccessTokenScope = z.infer<
  typeof workspaceAccessTokenScopeSchema
>;
export type WorkspaceAccessToken = z.infer<typeof workspaceAccessTokenSchema>;
export type CreateWorkspaceAccessToken = z.infer<
  typeof createWorkspaceAccessTokenSchema
>;
export type CreatedWorkspaceAccessToken = z.infer<
  typeof createdWorkspaceAccessTokenSchema
>;
