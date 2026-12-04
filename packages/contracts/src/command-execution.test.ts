import { expect, test } from "vitest";
import { commandLimits } from "./commands.js";
import {
  commandExecutionRequestSchema,
  commandExecutionResponseSchema,
  commandResultSchema,
  commandTerminalStatusSchema,
} from "./command-execution.js";

const id = "11111111-1111-4111-8111-111111111111";
test("historical Docker and new Podman receipts retain their finite provenance without rewriting history", () => {
  const empty = { head: "", tail: "", omittedBytes: 0, artifact: null };
  const historical = commandResultSchema.parse({
    version: "command-result-v1",
    executionOperationId: id,
    commandDigest: "a".repeat(64),
    verificationDigest: "b".repeat(64),
    state: "failed",
    reason: "sandbox_setup_failed",
    exitCode: null,
    signal: null,
    limits: commandLimits,
    runtime: {
      kind: "rootless-docker",
      imageDigest: `sha256:${"c".repeat(64)}`,
    },
    stdout: empty,
    stderr: empty,
    diff: null,
    changedFiles: { complete: false, files: [] },
    cleanup: "completed",
    sourceCleanup: "completed",
    startedAt: "2026-09-08T00:00:00.000Z",
    completedAt: "2026-09-08T00:00:01.000Z",
  });
  const bytes = JSON.stringify(historical);
  expect(JSON.stringify(commandResultSchema.parse(JSON.parse(bytes)))).toBe(
    bytes,
  );
  expect(
    commandResultSchema.parse({
      ...historical,
      runtime: { ...historical.runtime, kind: "rootless-podman" },
    }).runtime.kind,
  ).toBe("rootless-podman");
  expect(
    commandResultSchema.safeParse({
      ...historical,
      runtime: { ...historical.runtime, kind: "docker-compat" },
    }).success,
  ).toBe(false);
});
test("a never-started receipt binds the operation and exact body without claiming sandbox output", () => {
  const receipt = {
    version: "command-not-started-v1",
    executionOperationId: id,
    commandDigest: "a".repeat(64),
    signedBodyDigest: "b".repeat(64),
    reason: "verification_denied",
  };
  expect(commandExecutionResponseSchema.parse(receipt)).toEqual(receipt);
  expect(
    commandExecutionResponseSchema.safeParse({
      ...receipt,
      signedBodyDigest: undefined,
    }).success,
  ).toBe(false);
  expect(
    commandExecutionResponseSchema.safeParse({ ...receipt, exitCode: 0 })
      .success,
  ).toBe(false);
  expect(commandResultSchema.safeParse(receipt).success).toBe(false);
  expect(commandTerminalStatusSchema.safeParse("running").success).toBe(false);
  expect(commandTerminalStatusSchema.parse("review_denied")).toBe(
    "review_denied",
  );
});
test("execution authority requires exact command identity, fixed policy and a consumed review", () => {
  const input = {
    version: "command-execution-v1",
    requestOperationId: id,
    executionOperationId: id,
    executionId: id,
    command: {
      version: "command-request-v1",
      workspaceId: id,
      analysisSessionId: id,
      attemptId: id,
      commandRequestId: id,
      generation: 1,
      command: {
        executable: "node",
        arguments: ["-e", "1"],
        workingDirectory: ".",
      },
      sources: ["context", "code"].map((kind) => ({
        kind,
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      })),
      limits: commandLimits,
      network: "none",
      secrets: [],
      resultContractVersion: "command-result-v1",
    },
    commandDigest: "a".repeat(64),
    policyDecisionId: id,
    policy: {
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    },
    reviewId: id,
    objectPrefix: `workspaces/${id}/sessions/${id}/commands/${id}/executions/${id}`,
  };
  expect(commandExecutionRequestSchema.safeParse(input).success).toBe(true);
  expect(
    commandExecutionRequestSchema.safeParse({ ...input, reviewId: null })
      .success,
  ).toBe(false);
  expect(
    commandExecutionRequestSchema.safeParse({
      ...input,
      objectPrefix: "other-workspace",
    }).success,
  ).toBe(false);
  expect(
    commandExecutionRequestSchema.safeParse({
      ...input,
      requestOperationId: "22222222-2222-4222-8222-222222222222",
    }).success,
  ).toBe(false);
  expect(
    commandResultSchema.safeParse({
      version: "command-result-v1",
      state: "completed",
      exitCode: 0,
    }).success,
  ).toBe(false);
});
