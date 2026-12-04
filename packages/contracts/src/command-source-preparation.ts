import { z } from "zod";
import { commandSourceSchema } from "./commands.js";
import { repositoryCredentialSchema } from "./repository-credential.js";

const id = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}(?![\s\S])/);
export const commandRepositoryUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    // oxlint-disable-next-line no-control-regex
    if (/[\s\\\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)) return false;
    try {
      const url = new URL(value);
      return (
        /^https?:\/\//.test(value) &&
        !url.username &&
        !url.password &&
        !value.includes("?") &&
        !value.includes("#") &&
        Boolean(url.hostname)
      );
    } catch {
      return false;
    }
  }, "Repository requires a credential-free HTTP(S) URL");
const source = z
  .object({
    kind: z.enum(["context", "code"]),
    availability: z.enum(["available", "unavailable"]),
    connectionId: id.nullable(),
    sourceGeneration: z.number().int().positive().nullable(),
    snapshotId: id.nullable(),
    revision: z
      .string()
      .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/)
      .nullable(),
    url: commandRepositoryUrlSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const { url, ...pin } = value;
    if (
      !commandSourceSchema.safeParse(pin).success ||
      (value.availability === "available") !== (url !== undefined)
    )
      ctx.addIssue({
        code: "custom",
        message: "Repository descriptor must match source availability",
      });
  });
export const commandSourceDescriptorSchema = z
  .object({
    version: z.literal("command-source-descriptor-v1"),
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    executionId: id,
    executionOperationId: id,
    sources: z
      .array(source)
      .length(2)
      .refine(
        (sources) =>
          sources[0]?.kind === "context" && sources[1]?.kind === "code",
        "Sources must be context then code",
      ),
  })
  .strict();
export type CommandSourceDescriptor = z.infer<
  typeof commandSourceDescriptorSchema
>;
export const canonicalizeCommandSourceDescriptor = (value: unknown) =>
  JSON.stringify(commandSourceDescriptorSchema.parse(value));
export async function digestCommandSourceDescriptor(value: unknown) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalizeCommandSourceDescriptor(value)),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
const binding = z.object({
  requestOperationId: id,
  executionOperationId: id,
  policyDecisionId: id,
  commandDigest: digest,
  executionBodyDigest: digest,
  descriptorDigest: digest,
});
export const commandSourcePreparationSchema = binding
  .extend({
    version: z.literal("command-source-preparation-v1"),
    descriptor: commandSourceDescriptorSchema,
    credentials: z
      .array(
        z
          .object({
            kind: z.enum(["context", "code"]),
            connectionId: id,
            credential: repositoryCredentialSchema,
          })
          .strict(),
      )
      .max(2)
      .default([]),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.requestOperationId === value.executionOperationId ||
      value.descriptor.executionOperationId !== value.executionOperationId ||
      new Set(value.credentials.map((entry) => entry.kind)).size !==
        value.credentials.length ||
      value.credentials.some(
        (entry) =>
          !value.descriptor.sources.some(
            (source) =>
              source.availability === "available" &&
              source.kind === entry.kind &&
              source.connectionId === entry.connectionId,
          ),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Delivery identity or credential association mismatch",
      });
  });
export type CommandSourcePreparation = z.infer<
  typeof commandSourcePreparationSchema
>;
export const commandPreparationRequiredSchema = z
  .object({
    version: z.literal("command-preparation-required-v1"),
    executionOperationId: id,
    commandDigest: digest,
    signedBodyDigest: digest,
  })
  .strict();
export const commandPreparationFailureReasonSchema = z.enum([
  "source_unavailable",
  "source_provenance_invalid",
  "source_credentials_unavailable",
  "source_credentials_rejected",
  "source_verification_denied",
  "source_unsafe",
  "source_object_format_unsupported",
  "source_revision_unavailable",
  "source_capacity_exhausted",
  "source_deadline_exceeded",
  "source_attempts_exhausted",
  "source_transport_unavailable",
]);
export type CommandPreparationFailureReason = z.infer<
  typeof commandPreparationFailureReasonSchema
>;
export const commandSourceCleanupSchema = z.enum([
  "pending",
  "completed",
  "failed",
]);
export const commandPreparationVerificationSchema = binding
  .extend({ preparationBodyDigest: digest })
  .strict();
export type CommandPreparationVerification = z.infer<
  typeof commandPreparationVerificationSchema
>;
export const commandSourcePreparationResultSchema = binding
  .extend({
    version: z.literal("command-source-preparation-result-v1"),
    preparationBodyDigest: digest,
    verificationDigest: digest,
    state: z.literal("prepared"),
    sources: z
      .array(commandSourceSchema)
      .length(2)
      .refine(
        (sources) =>
          sources[0]?.kind === "context" &&
          sources[1]?.kind === "code" &&
          sources[1].availability === "available",
      ),
  })
  .strict();
export type CommandSourcePreparationResult = z.infer<
  typeof commandSourcePreparationResultSchema
>;
export const commandSourceDeliveryFailureSchema = binding
  .extend({
    version: z.literal("command-source-delivery-failure-v1"),
    preparationBodyDigest: digest,
    reason: commandPreparationFailureReasonSchema,
    retryable: z.boolean(),
  })
  .strict();
export const commandSourcePreparationResponseSchema = z.union([
  commandSourcePreparationResultSchema,
  commandSourceDeliveryFailureSchema,
]);
export type CommandSourcePreparationResponse = z.infer<
  typeof commandSourcePreparationResponseSchema
>;
export const commandSourceFailureSchema = binding
  .extend({
    version: z.literal("command-source-failure-v1"),
    reason: commandPreparationFailureReasonSchema,
  })
  .strict()
  .refine((value) => value.requestOperationId !== value.executionOperationId);
export type CommandSourceFailure = z.infer<typeof commandSourceFailureSchema>;
export const commandSourceFailureResultSchema = binding
  .extend({
    version: z.literal("command-source-failure-result-v1"),
    failureBodyDigest: digest,
    reason: commandPreparationFailureReasonSchema,
    state: z.enum(["not_started", "existing", "pending"]),
    sourceCleanup: commandSourceCleanupSchema,
  })
  .strict();
export type CommandSourceFailureResult = z.infer<
  typeof commandSourceFailureResultSchema
>;
export const commandPreparationVisibilitySchema = z
  .object({
    state: z.enum(["pending", "preparing", "prepared", "failed"]),
    reason: commandPreparationFailureReasonSchema.nullable(),
    reconciliation: z.enum(["pending", "completed"]),
    sourceCleanup: commandSourceCleanupSchema,
  })
  .strict();
export const commandPreparationLimits = Object.freeze({
  deadlineMs: 900_000,
  attempts: 3,
  retryMs: 10_000,
  passMs: 240_000,
  fetchMs: 90_000,
  gitMs: 30_000,
  verificationMs: 10_000,
  lockMs: 10_000,
  cleanupMs: 30_000,
  requestBytes: 65_536,
  diagnosticBytes: 65_536,
  mirrorBytes: 4 * 1024 ** 3,
  targetBytes: 8 * 1024 ** 3,
  totalBytes: 32 * 1024 ** 3,
  freeBytes: 2 * 1024 ** 3,
});
