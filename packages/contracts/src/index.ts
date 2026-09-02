import { z } from "zod";

export const idSchema = z.string().uuid();

export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});

export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.enum(["api", "worker", "runner"]),
});

export const userSchema = z.object({
  id: idSchema,
  email: z.string().email(),
  name: z.string().min(1),
  isAdministrator: z.boolean(),
});

export const sessionSchema = z.object({ user: userSchema });
export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).max(256),
});

export const capabilitySchema = z.enum(["core", "product", "design", "delivery"]);
export const workspaceRoleSchema = z.enum(["owner", "product_contributor", "designer", "engineer", "reviewer", "viewer"]);
export const workspaceActionSchema = z.enum(["workspace.view", "workspace.setup", "members.manage", "product.use", "design.use", "delivery.use", "engineering.use", "reviews.manage"]);
export const workspaceModuleSchema = z.enum(["product", "design", "delivery"]);
export const systemActionSchema = z.literal("system.operate");
export const policyDecisionSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("allow") }),
  z.object({ outcome: z.literal("deny"), reason: z.enum(["membership_required", "role_forbidden", "capability_disabled"]) }),
  z.object({ outcome: z.literal("approval_required") }),
]);
const capabilitiesSchema = z.array(capabilitySchema).refine((value) => value.includes("core"), {
  message: "Core capability is required",
}).refine((value) => new Set(value).size === value.length, {
  message: "Capabilities must be unique",
});
export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string().min(2).max(100),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  capabilities: capabilitiesSchema,
  role: workspaceRoleSchema,
  actions: z.array(workspaceActionSchema),
  createdAt: z.string().datetime(),
});
export const createWorkspaceSchema = workspaceSchema.pick({
  name: true,
  slug: true,
  capabilities: true,
});

export const workspaceMemberSchema = userSchema.pick({ id: true, email: true, name: true }).extend({ role: workspaceRoleSchema });
export const addWorkspaceMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: workspaceRoleSchema,
});
export const changeWorkspaceMemberRoleSchema = z.object({ role: workspaceRoleSchema });
export const workspaceModuleResponseSchema = z.object({ module: workspaceModuleSchema, status: z.literal("available") });
export const workspaceJobSchema = z.object({
  workspaceId: idSchema,
  operationId: idSchema,
  requestedByUserId: idSchema,
  action: z.literal("workspace.setup"),
});

export const eventSchema = z.object({
  id: z.coerce.number().int().positive(),
  workspaceId: idSchema,
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime(),
});

export type Login = z.infer<typeof loginSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Capability = z.infer<typeof capabilitySchema>;
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspaceAction = z.infer<typeof workspaceActionSchema>;
export type SystemAction = z.infer<typeof systemActionSchema>;
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;
export type AddWorkspaceMember = z.infer<typeof addWorkspaceMemberSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type CreateWorkspace = z.infer<typeof createWorkspaceSchema>;
export type WorkspaceJob = z.infer<typeof workspaceJobSchema>;
export type Event = z.infer<typeof eventSchema>;
