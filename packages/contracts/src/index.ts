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
});

export const sessionSchema = z.object({ user: userSchema });
export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).max(256),
});

export const capabilitySchema = z.enum(["core", "product", "design", "delivery"]);
export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string().min(2).max(100),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  capabilities: z.array(capabilitySchema),
  createdAt: z.string().datetime(),
});
export const createWorkspaceSchema = workspaceSchema.pick({
  name: true,
  slug: true,
  capabilities: true,
}).refine((value) => value.capabilities.includes("core"), {
  message: "Core capability is required",
  path: ["capabilities"],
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
export type Workspace = z.infer<typeof workspaceSchema>;
export type CreateWorkspace = z.infer<typeof createWorkspaceSchema>;
export type Event = z.infer<typeof eventSchema>;
