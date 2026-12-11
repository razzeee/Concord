import { expect, test } from "vitest";
import {
  canonicalizeCommandSourceDescriptor,
  commandSourceDescriptorSchema,
  commandSourcePreparationSchema,
  digestCommandSourceDescriptor,
} from "./command-source-preparation.js";
import { commandExecutionResponseSchema } from "./command-execution.js";

const id = "11111111-1111-4111-8111-111111111111";
const descriptor = {
  version: "command-source-descriptor-v1",
  workspaceId: id,
  analysisSessionId: id,
  attemptId: id,
  commandRequestId: id,
  executionId: id,
  executionOperationId: id,
  sources: [
    {
      kind: "context",
      availability: "unavailable",
      connectionId: null,
      sourceGeneration: null,
      snapshotId: null,
      revision: null,
    },
    {
      kind: "code",
      availability: "available",
      connectionId: id,
      sourceGeneration: 1,
      snapshotId: id,
      revision: "a".repeat(40),
      url: "https://git.example.test/team/app.git",
    },
  ],
};

test("execution distinguishes preparation required and fenced source failure from runtime receipts", () => {
  expect(
    commandExecutionResponseSchema.safeParse({
      version: "command-preparation-required-v1",
      executionOperationId: id,
      commandDigest: "a".repeat(64),
      signedBodyDigest: "b".repeat(64),
    }).success,
  ).toBe(true);
  const failed = {
    version: "command-not-started-v1",
    executionOperationId: id,
    commandDigest: "a".repeat(64),
    signedBodyDigest: "b".repeat(64),
    reason: "source_unavailable",
    descriptorDigest: "c".repeat(64),
    sourceCleanup: "pending",
  };
  expect(commandExecutionResponseSchema.safeParse(failed).success).toBe(true);
  expect(
    commandExecutionResponseSchema.safeParse({
      ...failed,
      sourceCleanup: undefined,
    }).success,
  ).toBe(false);
  expect(
    commandExecutionResponseSchema.safeParse({ ...failed, exitCode: 0 })
      .success,
  ).toBe(false);
});

test("descriptor hashing binds historical URL and rejects unknown authority and unordered pins", async () => {
  const parsed = commandSourceDescriptorSchema.parse(descriptor);
  expect(canonicalizeCommandSourceDescriptor(parsed)).toBe(
    JSON.stringify(descriptor),
  );
  expect(await digestCommandSourceDescriptor(parsed)).not.toBe(
    await digestCommandSourceDescriptor({
      ...parsed,
      sources: [
        parsed.sources[0]!,
        { ...parsed.sources[1]!, url: "https://other.example.test/app.git" },
      ],
    }),
  );
  expect(
    commandSourceDescriptorSchema.safeParse({ ...descriptor, mount: "/etc" })
      .success,
  ).toBe(false);
  expect(
    commandSourceDescriptorSchema.safeParse({
      ...descriptor,
      sources: [...descriptor.sources].reverse(),
    }).success,
  ).toBe(false);
});

test.each([
  [
    "https://secret@git.example.test/docs",
    "https://git.example.test/app?token=secret",
  ],
  ["https://git.example.test/docs#secret", "ssh://git.example.test/app"],
  ["/tmp/docs", "https://git.example.test/app\n"],
])(
  "reports invalid URLs on both available sources: %s and %s",
  (contextUrl, codeUrl) => {
    const pin = descriptor.sources[1]!;
    const result = commandSourceDescriptorSchema.safeParse({
      ...descriptor,
      sources: [
        { ...pin, kind: "context", url: contextUrl },
        { ...pin, url: codeUrl },
      ],
    });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      ["sources", 0, "url"],
      ["sources", 1, "url"],
    ]);
  },
);

test("transient credentials bind to an available source and a separate delivery identity", async () => {
  const input = {
    version: "command-source-preparation-v1",
    requestOperationId: "22222222-2222-4222-8222-222222222222",
    executionOperationId: id,
    policyDecisionId: id,
    commandDigest: "b".repeat(64),
    executionBodyDigest: "c".repeat(64),
    descriptor,
    descriptorDigest: await digestCommandSourceDescriptor(descriptor),
    credentials: [
      { kind: "code", connectionId: id, credential: { token: "secret" } },
    ],
  };
  expect(commandSourcePreparationSchema.safeParse(input).success).toBe(true);
  expect(
    commandSourcePreparationSchema.safeParse({
      ...input,
      requestOperationId: id,
    }).success,
  ).toBe(false);
  expect(
    commandSourcePreparationSchema.safeParse({
      ...input,
      credentials: [{ ...input.credentials[0], kind: "context" }],
    }).success,
  ).toBe(false);
  expect(
    commandSourcePreparationSchema.safeParse({
      ...input,
      credentials: [...input.credentials, ...input.credentials],
    }).success,
  ).toBe(false);
});
