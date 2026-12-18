import { z } from "zod";
import { sharedDisplayNameSchema } from "./shared-identity.js";

const encoder = new TextEncoder();
const boundedString = (bytes: number) =>
  z.string().refine(
    (value) =>
      // oxlint-disable-next-line no-control-regex
      !/[\u0000\uD800-\uDFFF]/u.test(value) &&
      encoder.encode(value).byteLength <= bytes,
    "String exceeds its UTF-8 byte limit, contains NUL, or has unpaired surrogates",
  );

export const commandSchema = z
  .object({
    executable: z.string().regex(/^[a-z][a-z0-9._+-]{0,63}(?![\s\S])/),
    arguments: z.array(boundedString(4096)).max(128),
    workingDirectory: boundedString(1024).refine(
      (value) =>
        value === "." ||
        (!value.includes("\\") &&
          value
            .split("/")
            .every(
              (segment) =>
                segment !== "" && segment !== "." && segment !== "..",
            )),
      "Working directory must be a traversal-safe relative path",
    ),
  })
  .strict()
  .refine(
    (command) =>
      encoder.encode(command.executable).byteLength +
        command.arguments.reduce(
          (bytes, argument) => bytes + encoder.encode(argument).byteLength,
          0,
        ) <=
      32768,
    "Executable and arguments exceed 32 KiB",
  );

export type Command = z.infer<typeof commandSchema>;

export const commandLimits = Object.freeze({
  profile: "isolated-command-v1",
  cpus: 1,
  memoryBytes: 536870912,
  processes: 128,
  workspaceBytes: 1073741824,
  wallTimeMs: 300000,
  stdoutBytes: 10485760,
  stderrBytes: 10485760,
  diffBytes: 20971520,
  changedFiles: 10000,
} as const);

export const commandLimitsSchema = z
  .object({
    profile: z.literal(commandLimits.profile),
    cpus: z.literal(commandLimits.cpus),
    memoryBytes: z.literal(commandLimits.memoryBytes),
    processes: z.literal(commandLimits.processes),
    workspaceBytes: z.literal(commandLimits.workspaceBytes),
    wallTimeMs: z.literal(commandLimits.wallTimeMs),
    stdoutBytes: z.literal(commandLimits.stdoutBytes),
    stderrBytes: z.literal(commandLimits.stderrBytes),
    diffBytes: z.literal(commandLimits.diffBytes),
    changedFiles: z.literal(commandLimits.changedFiles),
  })
  .strict();

const availableCommandSourceSchema = z
  .object({
    kind: z.enum(["context", "code"]),
    availability: z.literal("available"),
    connectionId: z.string().uuid(),
    sourceGeneration: z.number().int().positive(),
    snapshotId: z.string().uuid(),
    revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/),
  })
  .strict();

export const commandSourceSchema = z.discriminatedUnion("availability", [
  availableCommandSourceSchema,
  availableCommandSourceSchema
    .extend({
      availability: z.literal("unavailable"),
      connectionId: availableCommandSourceSchema.shape.connectionId.nullable(),
      sourceGeneration:
        availableCommandSourceSchema.shape.sourceGeneration.nullable(),
      snapshotId: z.null(),
      revision: availableCommandSourceSchema.shape.revision.nullable(),
    })
    .refine((source) => {
      const provenance = [
        source.connectionId,
        source.sourceGeneration,
        source.revision,
      ];
      return (
        provenance.every((value) => value === null) ||
        provenance.every((value) => value !== null)
      );
    }, "Unavailable source provenance must be complete or absent"),
]);

// Schema key order is the v1 wire order, including every nested object.
export const commandRequestSchema = z
  .object({
    version: z.literal("command-request-v1"),
    workspaceId: z.string().uuid(),
    analysisSessionId: z.string().uuid(),
    attemptId: z.string().uuid(),
    commandRequestId: z.string().uuid(),
    generation: z.number().int().positive(),
    command: commandSchema,
    sources: z
      .array(commandSourceSchema)
      .length(2)
      .refine(
        (sources) => new Set(sources.map((source) => source.kind)).size === 2,
        "Both context and code pins are required",
      ),
    network: z.literal("none"),
    secrets: z.array(z.never()).length(0),
    limits: commandLimitsSchema,
    resultContractVersion: z.literal("command-result-v1"),
  })
  .strict()
  .brand<"NormalizedCommandRequest">();

export type NormalizedCommandRequest = z.infer<typeof commandRequestSchema>;

// Kept distinct from command-request-v1: a revision-only runner must reject
// this envelope rather than silently execute its command on the base checkout.
const snapshotChecksum = z.string().regex(/^[0-9a-f]{64}(?![\s\S])/);
export const workbenchCaptureSchema = z
  .object({
    threadId: z.string().uuid(),
    baseChecksum: snapshotChecksum,
    worktreeChecksum: snapshotChecksum,
    reviewDiffChecksum: snapshotChecksum,
    baseBytes: z.number().int().positive().max(commandLimits.diffBytes),
    worktreeBytes: z.number().int().positive().max(commandLimits.diffBytes),
    // Reject rather than truncate a diff the reviewer cannot see in full.
    reviewDiff: boundedString(256 * 1024),
  })
  .strict();
export type WorkbenchCapture = z.infer<typeof workbenchCaptureSchema>;
export const workbenchCommandRequestSchema = z
  .object({
    version: z.literal("workbench-command-request-v1"),
    requestedByUserId: z.string().uuid().optional(),
    threadId: z.string().uuid(),
    request: commandRequestSchema,
    baseChecksum: snapshotChecksum,
    worktreeChecksum: snapshotChecksum,
    reviewDiffChecksum: snapshotChecksum,
  })
  .strict()
  .refine(
    ({ request }) =>
      request.sources.some(
        (source) =>
          source.kind === "code" && source.availability === "available",
      ),
    "Workbench commands require a pinned code revision",
  );
export type WorkbenchCommandRequest = z.infer<
  typeof workbenchCommandRequestSchema
>;

function commandDecisionSchema<
  O extends string,
  R extends string,
  S extends string,
>(outcome: O, ruleId: R, reason: S) {
  return z
    .object({
      outcome: z.literal(outcome),
      policyVersion: z.literal("command-policy-v1"),
      ruleId: z.literal(ruleId),
      reason: z.literal(reason),
      limits: commandLimitsSchema,
    })
    .strict();
}

export const commandPolicyDecisionSchema = z.discriminatedUnion("ruleId", [
  commandDecisionSchema("allow", "command.git-read-only", "read_only_git"),
  commandDecisionSchema(
    "approval_required",
    "command.local-tool-review",
    "local_tool_requires_review",
  ),
  commandDecisionSchema(
    "approval_required",
    "command.git-local-review",
    "local_git_requires_review",
  ),
  commandDecisionSchema("deny", "command.invalid", "invalid_command_request"),
  commandDecisionSchema(
    "deny",
    "command.executable-denied",
    "executable_not_permitted",
  ),
  commandDecisionSchema("deny", "command.git-denied", "git_form_not_permitted"),
]);

export type CommandPolicyDecision = z.infer<typeof commandPolicyDecisionSchema>;

export const commandDestinationSchema = z
  .string()
  .max(255)
  .url()
  .refine(
    (value) => {
      const url = URL.parse(value);
      return (
        url?.protocol === "https:" &&
        url.origin === value &&
        !url.hostname.includes("*")
      );
    },
    {
      message:
        "Use an exact HTTPS origin without credentials, a path or a wildcard.",
    },
  );
export const requestCommandDestinationSchema = z
  .object({
    destination: commandDestinationSchema,
    expectedDigest: snapshotChecksum,
  })
  .strict();
export const commandSecretNameSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}(?![\s\S])/);
export const requestCommandSecretSchema = z
  .object({
    secretName: commandSecretNameSchema,
    expectedDigest: snapshotChecksum,
  })
  .strict();
export const requestPrivateValueSchema = z.strictObject({
  purpose: z.string().trim().min(1).max(300),
  expectedDigest: snapshotChecksum,
});
export const privateCommandRequestSchema = requestPrivateValueSchema.extend({
  threadId: z.string().uuid(),
  requester: z.string().min(1),
});
export type PrivateCommandRequest = z.infer<typeof privateCommandRequestSchema>;
const privateCommandTarget = z.strictObject({
  sessionId: z.string().uuid(),
  expectedDigest: snapshotChecksum,
});
export const privateCommandDecisionSchema = z.discriminatedUnion("action", [
  privateCommandTarget.extend({ action: z.enum(["decline", "cancel"]) }),
  privateCommandTarget.extend({
    action: z.literal("answer"),
    value: z.string().min(1).max(8192),
  }),
]);
export type PrivateCommandDecision = z.infer<
  typeof privateCommandDecisionSchema
>;
export const commandReviewRequestSchema = z
  .object({
    expectedSecretName: commandSecretNameSchema.optional(),
    expectedDestination: commandDestinationSchema.optional(),
    expectedDigest: snapshotChecksum.optional(),
    note: z.string().max(1000).optional(),
    alwaysAllow: z.boolean().optional(),
  })
  .strict();

export const workbenchCommandGrantSchema = z
  .object({
    id: z.string().uuid(),
    threadId: z.string().uuid(),
    executable: z.string(),
    commandPrefix: z.array(z.string()),
    commandPattern: z.string(),
    grantedBy: z
      .object({
        id: z.string().uuid(),
        name: sharedDisplayNameSchema,
      })
      .strict(),
    createdAt: z.string(),
  })
  .strict();
export type WorkbenchCommandGrant = z.infer<typeof workbenchCommandGrantSchema>;

export const commandReviewExpiryJobSchema = z
  .object({
    workspaceId: z.string().uuid(),
    analysisSessionId: z.string().uuid(),
    attemptId: z.string().uuid(),
    commandId: z.string().uuid(),
    policyDecisionId: z.string().uuid(),
  })
  .strict();

export function canonicalizeCommandRequest(
  request: NormalizedCommandRequest,
): string {
  return JSON.stringify(commandRequestSchema.parse(request));
}

export async function digestCommandRequest(
  request: NormalizedCommandRequest,
): Promise<string> {
  return digestCanonicalRequest(canonicalizeCommandRequest(request));
}

export async function digestWorkbenchCommandRequest(
  request: WorkbenchCommandRequest,
): Promise<string> {
  return digestCanonicalRequest(
    JSON.stringify(workbenchCommandRequestSchema.parse(request)),
  );
}

async function digestCanonicalRequest(json: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(json));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
