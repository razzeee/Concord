import { z } from "zod";
import {
  commandDestinationSchema,
  commandSecretNameSchema,
  privateCommandRequestSchema,
} from "./commands.js";
import {
  commandLimits,
  commandLimitsSchema,
  commandPolicyDecisionSchema,
  commandRequestSchema,
  workbenchCaptureSchema,
} from "./commands.js";
import {
  commandPreparationRequiredSchema,
  commandPreparationFailureReasonSchema,
  commandSourceCleanupSchema,
  commandPreparationVisibilitySchema,
} from "./command-source-preparation.js";

export const commandDigestSchema = z.string().regex(/^[0-9a-f]{64}(?![\s\S])/);
export const commandDestinationResponseSchema = z
  .object({
    status: z.number().int().min(100).max(999),
    bytes: z.array(z.number().int().min(0).max(255)).max(32768).optional(),
  })
  .strict();
export type CommandDestinationResponse = z.infer<
  typeof commandDestinationResponseSchema
>;
export const commandStatusSchema = z.enum([
  "policy_denied",
  "waiting_for_approval",
  "review_denied",
  "review_expired",
  "stale",
  "execution_queued",
  "running",
  "completed",
  "failed",
  "timed_out",
  "cancelled",
]);
export const commandTerminalStatusSchema = commandStatusSchema.exclude([
  "waiting_for_approval",
  "execution_queued",
  "running",
]);
export type CommandTerminalStatus = z.infer<typeof commandTerminalStatusSchema>;
export const commandJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    analysisSessionId: z.string().uuid(),
    attemptId: z.string().uuid(),
    commandId: z.string().uuid(),
    policyDecisionId: z.string().uuid(),
    operationId: z.string().uuid(),
  })
  .strict();
export type CommandJob = z.infer<typeof commandJobSchema>;

export function commandObjectPrefix(
  workspaceId: string,
  sessionId: string,
  commandId: string,
  executionId: string,
) {
  return `workspaces/${workspaceId}/sessions/${sessionId}/commands/${commandId}/executions/${executionId}`;
}

const executionFields = z
  .object({
    version: z.literal("command-execution-v1"),
    requestOperationId: z.string().uuid(),
    executionOperationId: z.string().uuid(),
    executionId: z.string().uuid(),
    command: commandRequestSchema,
    commandDigest: commandDigestSchema,
    policyDecisionId: z.string().uuid(),
    policy: commandPolicyDecisionSchema,
    reviewId: z.string().uuid().nullable(),
    objectPrefix: z.string(),
  })
  .strict();
function hasExecutionAuthority(
  body: Omit<z.infer<typeof executionFields>, "version">,
) {
  return (
    body.requestOperationId === body.executionOperationId &&
    body.objectPrefix ===
      commandObjectPrefix(
        body.command.workspaceId,
        body.command.analysisSessionId,
        body.command.commandRequestId,
        body.executionId,
      ) &&
    (body.policy.outcome === "allow"
      ? body.reviewId === null
      : body.policy.outcome === "approval_required" && body.reviewId !== null)
  );
}
export const commandExecutionRequestSchema = executionFields
  .extend({
    secretGrant: z
      .object({
        name: commandSecretNameSchema.nullable(),
        commandDigest: commandDigestSchema,
        reviewId: z.string().uuid(),
        executionId: z.string().uuid(),
        operationId: z.string().uuid(),
        expiresAt: z.string().datetime(),
      })
      .strict()
      .optional(),
    destinationGrant: z
      .object({
        origin: commandDestinationSchema,
        commandDigest: commandDigestSchema,
        reviewId: z.string().uuid(),
        operationId: z.string().uuid(),
        expiresAt: z.string().datetime(),
      })
      .strict()
      .optional(),
  })
  .refine(
    (body) =>
      hasExecutionAuthority(body) &&
      (!body.secretGrant ||
        (!body.destinationGrant &&
          body.secretGrant.executionId === body.executionId &&
          body.secretGrant.commandDigest === body.commandDigest &&
          body.secretGrant.reviewId === body.reviewId &&
          body.secretGrant.operationId === body.executionOperationId)) &&
      (!body.destinationGrant ||
        (body.destinationGrant.commandDigest === body.commandDigest &&
          body.destinationGrant.reviewId === body.reviewId &&
          body.destinationGrant.operationId === body.executionOperationId)),
    "Execution requires recorded authority and operation-scoped objects",
  );
export const workbenchExecutionRequestSchema = executionFields
  .extend({
    version: z.literal("workbench-execution-v1"),
    requestedByUserId: z.string().uuid(),
    capture: workbenchCaptureSchema.omit({ reviewDiff: true }),
  })
  .refine(hasExecutionAuthority);
export type WorkbenchExecutionRequest = z.infer<
  typeof workbenchExecutionRequestSchema
>;
export type CommandExecutionRequest = z.infer<
  typeof commandExecutionRequestSchema
>;
export const commandCancellationRequestSchema = z
  .object({
    version: z.literal("command-cancellation-v1"),
    requestOperationId: z.string().uuid(),
    executionOperationId: z.string().uuid(),
    policyDecisionId: z.string().uuid(),
    commandDigest: commandDigestSchema,
  })
  .strict()
  .refine(
    (body) => body.requestOperationId !== body.executionOperationId,
    "Cancellation has a separate operation identity",
  );
export type CommandCancellationRequest = z.infer<
  typeof commandCancellationRequestSchema
>;
export const commandCancellationResponseSchema = z
  .object({ accepted: z.literal(true), started: z.boolean() })
  .strict();

const path = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !value.includes("\\") &&
      !value.includes("\0") &&
      value
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."),
  );
export const commandArtifactSchema = z
  .object({
    bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    key: path,
    bytes: z.number().int().nonnegative(),
    mediaType: z.enum([
      "application/octet-stream",
      "text/plain; charset=utf-8",
      "text/x-diff",
    ]),
    checksum: commandDigestSchema,
  })
  .strict();
export type CommandArtifact = z.infer<typeof commandArtifactSchema>;
// A preview retains 32 KiB of source bytes. Invalid UTF-8 may expand to
// three-byte replacement characters; the complete binary object is unchanged.
export const commandOutputSchema = z
  .object({
    head: z
      .string()
      .refine((value) => new TextEncoder().encode(value).length <= 3 * 32768),
    tail: z
      .string()
      .refine((value) => new TextEncoder().encode(value).length <= 3 * 32768),
    omittedBytes: z.number().int().nonnegative(),
    artifact: commandArtifactSchema.nullable(),
  })
  .strict();
export const commandTerminalReasonSchema = z.enum([
  "process_exited",
  "cancelled",
  "wall_time_limit",
  "memory_limit",
  "process_limit",
  "disk_limit",
  "stdout_limit",
  "stderr_limit",
  "changed_file_limit",
  "diff_limit",
  "sandbox_setup_failed",
  "collection_failed",
  "object_upload_failed",
  "cleanup_failed",
]);
export const commandResultSchema = z
  .object({
    version: z.literal("command-result-v1"),
    executionOperationId: z.string().uuid(),
    commandDigest: commandDigestSchema,
    verificationDigest: commandDigestSchema,
    state: z.enum(["completed", "failed", "timed_out", "cancelled"]),
    reason: commandTerminalReasonSchema,
    exitCode: z.number().int().min(0).max(255).nullable(),
    signal: z
      .string()
      .regex(/^SIG[A-Z0-9]+$/)
      .max(32)
      .nullable(),
    limits: commandLimitsSchema,
    runtime: z
      .object({
        kind: z.enum(["rootless-podman", "qemu-kvm"]),
        imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      })
      .strict(),
    stdout: commandOutputSchema,
    stderr: commandOutputSchema,
    diff: commandArtifactSchema.nullable(),
    outputWithheld: z.literal("secret").optional(),
    diffBytesLowerBound: z.number().int().nonnegative().optional(),
    changedFiles: z
      .object({
        complete: z.boolean(),
        files: z
          .array(
            z
              .object({
                path,
                previousPath: path.optional(),
                change: z.enum([
                  "added",
                  "modified",
                  "deleted",
                  "renamed",
                  "mode_changed",
                ]),
              })
              .strict(),
          )
          .max(commandLimits.changedFiles),
      })
      .strict(),
    cleanup: z.enum(["completed", "failed"]),
    sourceCleanup: commandSourceCleanupSchema.optional(),
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((result, context) => {
    const invalid = (message: string) =>
      context.addIssue({ code: "custom", message });
    if (Date.parse(result.completedAt) < Date.parse(result.startedAt))
      invalid("Terminal time precedes execution start");
    if (
      result.outputWithheld &&
      (result.diff ||
        result.diffBytesLowerBound !== undefined ||
        result.changedFiles.complete ||
        result.changedFiles.files.length ||
        [result.stdout, result.stderr].some(
          (output) =>
            output.artifact ||
            output.head ||
            output.tail ||
            output.omittedBytes,
        ))
    )
      invalid("Secret-bearing output must be withheld");
    if (
      result.state === "completed" &&
      (result.reason !== "process_exited" ||
        (result.exitCode === null && result.signal === null) ||
        result.cleanup !== "completed" ||
        (!result.outputWithheld &&
          (!result.stdout.artifact ||
            !result.stderr.artifact ||
            !result.diff ||
            !result.changedFiles.complete)))
    )
      invalid("Completed execution requires a complete receipt and cleanup");
    if (result.state === "failed" && result.reason === "process_exited")
      invalid("A process exit is not an orchestration failure");
    if (
      (result.state === "timed_out") !==
      (result.reason === "wall_time_limit")
    )
      invalid("Timeout state and reason must agree");
    if ((result.state === "cancelled") !== (result.reason === "cancelled"))
      invalid("Cancellation state and reason must agree");
    if (
      result.cleanup === "failed" &&
      (result.state !== "failed" || result.reason !== "cleanup_failed")
    )
      invalid("Cleanup failure must remain a failed execution");
    if (
      result.reason === "diff_limit" &&
      (result.diff !== null ||
        result.diffBytesLowerBound === undefined ||
        result.diffBytesLowerBound <= commandLimits.diffBytes)
    )
      invalid(
        "An oversized diff requires its measured lower bound, never a partial object",
      );
    if (
      result.reason === "changed_file_limit" &&
      (result.changedFiles.complete ||
        result.changedFiles.files.length !== commandLimits.changedFiles)
    )
      invalid("Changed-file limits retain the bounded incomplete list");
    if (
      result.changedFiles.files.some(
        (file, index, files) =>
          index > 0 && files[index - 1]!.path >= file.path,
      )
    )
      invalid("Changed files must have unique, ordered paths");
    if (
      (result.stdout.artifact?.bytes ?? 0) > commandLimits.stdoutBytes ||
      (result.stderr.artifact?.bytes ?? 0) > commandLimits.stderrBytes ||
      (result.diff?.bytes ?? 0) > commandLimits.diffBytes
    )
      invalid("Artifacts exceed fixed retention limits");
  });
export type CommandResult = z.infer<typeof commandResultSchema>;
export const commandNotStartedSchema = z
  .object({
    version: z.literal("command-not-started-v1"),
    executionOperationId: z.string().uuid(),
    commandDigest: commandDigestSchema,
    signedBodyDigest: commandDigestSchema,
    reason: z.union([
      z.enum(["verification_denied", "cancelled"]),
      commandPreparationFailureReasonSchema,
    ]),
    descriptorDigest: commandDigestSchema.optional(),
    sourceCleanup: commandSourceCleanupSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.reason.startsWith("source_") ||
      (value.descriptorDigest !== undefined &&
        value.sourceCleanup !== undefined),
    "Source failure requires descriptor binding and independent cleanup state",
  );
export type CommandNotStarted = z.infer<typeof commandNotStartedSchema>;
export const commandExecutionResponseSchema = z.union([
  commandResultSchema,
  commandNotStartedSchema,
  commandPreparationRequiredSchema,
]);
export type CommandExecutionResponse = z.infer<
  typeof commandExecutionResponseSchema
>;
export const commandVerificationRequestSchema = z
  .object({
    operationId: z.string().uuid(),
    signedBodyDigest: commandDigestSchema,
  })
  .strict();
export const commandVerificationResponseSchema = z
  .object({
    verified: z.literal(true),
    verificationDigest: commandDigestSchema,
  })
  .strict();
export const commandVerificationOutcomeSchema = z.union([
  commandVerificationResponseSchema,
  z.object({ verified: z.literal(false) }).strict(),
]);
export const commandCapabilitiesSchema = z
  .object({
    execution: z.boolean(),
    workbenchExecution: z.boolean().optional(),
    reason: z.enum(["ready", "runtime_not_provisioned", "runtime_unavailable"]),
  })
  .strict()
  .refine(
    (capabilities) =>
      capabilities.execution === (capabilities.reason === "ready"),
    "Execution readiness and reason must agree",
  );

// Deliberately strips internal metadata. Never expose signatures, signed bodies,
// arbitrary errors, output or future metadata fields through the audit API.
export const commandAuditMetadataSchema = z.object({
  destination: commandDestinationSchema.optional(),
  secretName: commandSecretNameSchema.optional(),
  commandDigest: commandDigestSchema.optional(),
  operationId: z.string().uuid().nullable().optional(),
  policyDecisionId: z.string().uuid().optional(),
  reviewId: z.string().uuid().nullable().optional(),
  cancellationOperationId: z.string().uuid().optional(),
  code: z.string().max(128).optional(),
  ruleId: z.string().max(128).optional(),
  policyVersion: z.string().max(128).optional(),
  reason: z.string().max(128).optional(),
  state: z.string().max(32).optional(),
  exitCode: z.number().int().nullable().optional(),
  cleanup: z.enum(["pending", "completed", "failed"]).optional(),
  stale: z.boolean().optional(),
  limits: commandLimitsSchema.optional(),
  generation: z.number().int().positive().optional(),
  checksums: z.array(commandDigestSchema.nullable()).optional(),
  sourceCleanup: commandSourceCleanupSchema.optional(),
});

export const commandReceiptSchema = z
  .object({
    requestedDestination: commandDestinationSchema.optional(),
    requestedSecretName: commandSecretNameSchema.optional(),
    privateRequest: privateCommandRequestSchema
      .extend({ canRespond: z.boolean(), canAnswer: z.boolean() })
      .optional(),
    capture: workbenchCaptureSchema.optional(),
    waiting: z.boolean().optional(),
    waitCancelledBy: z.string().optional(),
    cancellationRequestedBy: z.string().optional(),
    id: z.string().uuid(),
    requestedByUserId: z.string().uuid(),
    generation: z.number().int().positive(),
    request: commandRequestSchema,
    digest: commandDigestSchema,
    status: commandStatusSchema,
    createdAt: z.string().datetime(),
    completedAt: z.string().datetime().nullable(),
    decision: z
      .object({
        id: z.string().uuid(),
        policy: commandPolicyDecisionSchema,
        expiresAt: z.string().datetime().nullable(),
      })
      .strict(),
    review: z
      .object({
        id: z.string().uuid(),
        reviewerUserId: z.string().uuid(),
        outcome: z.enum(["approved", "denied"]),
        note: z.string().nullable(),
        decidedAt: z.string().datetime(),
      })
      .strict()
      .nullable(),
    execution: z
      .object({
        id: z.string().uuid(),
        operationId: z.string().uuid(),
        state: z.enum([
          "queued",
          "running",
          "completed",
          "failed",
          "timed_out",
          "cancelled",
        ]),
        stale: z.boolean(),
        result: commandResultSchema.nullable(),
        preparation: commandPreparationVisibilitySchema.nullable().optional(),
      })
      .strict()
      .nullable(),
    audit: z.array(
      z
        .object({
          id: z.number().int(),
          action: z.string(),
          actorId: z.string().uuid().nullable(),
          outcome: z.string(),
          createdAt: z.string().datetime(),
          metadata: commandAuditMetadataSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type CommandReceipt = z.infer<typeof commandReceiptSchema>;
