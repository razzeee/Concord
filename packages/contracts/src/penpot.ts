import { z } from "zod";

import { commitShaSchema } from "./delivery.js";

export const storyMockupRequestSchema = z.object({
  instruction: z.string().optional(),
  replaceBoardId: z.string().optional(),
  sourceId: z.string().uuid(),
  artifactRevision: commitShaSchema,
  agentProfileId: z.string().optional(),
  board: z.record(z.string(), z.unknown()).optional(),
});
export type StoryMockupRequest = z.infer<typeof storyMockupRequestSchema>;

export const penpotErrorCodeSchema = z.enum([
  "penpot_credential_revoked",
  "penpot_rate_limited",
  "penpot_unavailable",
  "penpot_invalid_response",
  "penpot_revision_conflict",
  "penpot_storage_unavailable",
]);
export const savePenpotConnectionSchema = z
  .object({
    baseUrl: z
      .string()
      .url()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password &&
            !value.includes("?") &&
            !value.includes("#")
          );
        } catch {
          return false;
        }
      }, "Use an HTTP(S) base URL without credentials, query, or fragment")
      .transform((value) => new URL(value).href.replace(/\/+$/, "")),
    token: z.string().min(1).max(4096),
  })
  .strict();
export const testPenpotConnectionSchema = savePenpotConnectionSchema;
export const penpotAccountSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
});
export const penpotConnectionSchema = z.object({
  id: z.string().uuid(),
  baseUrl: z.string().url(),
  account: penpotAccountSchema,
  status: z.enum(["current", "unavailable"]),
  errorCode: penpotErrorCodeSchema.nullable(),
  credentialConfigured: z.literal(true),
});
export const penpotConnectionResponseSchema = z.object({
  connection: penpotConnectionSchema.nullable(),
});
export const penpotSourceSchema = z.object({
  id: z.string().uuid(),
  fileId: z.string().uuid(),
  name: z.string(),
  status: z.enum(["current", "stale", "unavailable", "failed"]),
  errorCode: penpotErrorCodeSchema.nullable(),
  sourceUrl: z.string().url().nullable(),
  synchronizedAt: z.string().datetime().nullable(),
  currentSnapshotId: z.string().uuid().nullable(),
});
export const addPenpotSourceSchema = z
  .object({ fileId: z.string().uuid() })
  .strict();
export const penpotSourcesResponseSchema = z.object({
  sources: z.array(penpotSourceSchema),
});
export const penpotObjectSchema = z.object({
  id: z.string(),
  kind: z.enum(["file", "board", "flow", "component"]),
  name: z.string(),
  pageId: z.string().nullable(),
  sourceUrl: z.string().url(),
});
export const penpotSnapshotSchema = z.object({
  id: z.string().uuid(),
  sourceRevision: z.string(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  sourceUrl: z.string().url(),
  createdAt: z.string().datetime(),
  objects: z.array(penpotObjectSchema),
  externalSnapshotId: z.string().uuid().nullable(),
});
export const penpotLinkedArtifactSchema = z.object({
  snapshotId: z.string().uuid().nullable(),
  objectId: z.string().min(1),
  artifactId: z.string().min(1),
  path: z.string().min(1),
  title: z.string().min(1),
  type: z.string().min(1),
  source: z.enum(["confirmed", "reviewed"]),
});
export const penpotSnapshotsResponseSchema = z.object({
  sourceStatus: penpotSourceSchema.shape.status,
  snapshots: z.array(penpotSnapshotSchema),
  linkedArtifacts: z.array(penpotLinkedArtifactSchema).default([]),
});
export type PenpotLinkedArtifact = z.infer<typeof penpotLinkedArtifactSchema>;
export type PenpotSnapshotHistory = z.infer<
  typeof penpotSnapshotsResponseSchema
>;
export const penpotWebhookResponseSchema = z.object({ url: z.string().url() });
export const penpotSynchronizationJobSchema = z.object({
  sourceId: z.string().uuid(),
  generation: z.number().int().positive(),
  connectionGeneration: z.number().int().positive(),
  operationId: z.string().uuid(),
});
export const userPenpotAccountSchema = z.object({
  userId: z.string().uuid(),
  baseUrl: z.string().url(),
  penpotProfileId: z.string().nullable(),
  penpotEmail: z.string().email(),
  penpotFullname: z.string(),
  status: z.enum(["active", "error"]),
  errorMessage: z.string().nullable(),
  hasPassword: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export const userPenpotAccountResponseSchema = z.object({
  account: userPenpotAccountSchema.nullable(),
  defaultBaseUrl: z.string().url().nullable(),
});
export const provisionUserPenpotSchema = z
  .object({
    baseUrl: z.string().url().max(2048).optional(),
  })
  .strict();
export type PenpotConnection = z.infer<typeof penpotConnectionSchema>;
export type PenpotSource = z.infer<typeof penpotSourceSchema>;
export type PenpotObject = z.infer<typeof penpotObjectSchema>;
export type PenpotSnapshotMetadata = z.infer<typeof penpotSnapshotSchema>;
export type PenpotSynchronizationJob = z.infer<
  typeof penpotSynchronizationJobSchema
>;
export type UserPenpotAccount = z.infer<typeof userPenpotAccountSchema>;
export type UserPenpotAccountResponse = z.infer<
  typeof userPenpotAccountResponseSchema
>;
