import { expect, test } from "vitest";
import {
  canonicalizeCommandRequest,
  commandPolicyDecisionSchema,
  commandRequestSchema,
  commandSchema,
  digestCommandRequest,
  digestWorkbenchCommandRequest,
  workbenchCommandRequestSchema,
} from "./index.js";

const id = "11111111-1111-4111-8111-111111111111";
const source = {
  kind: "context",
  availability: "available",
  connectionId: id,
  sourceGeneration: 1,
  snapshotId: id,
  revision: "a".repeat(40),
};
const request = {
  version: "command-request-v1",
  workspaceId: id,
  analysisSessionId: id,
  attemptId: id,
  commandRequestId: id,
  generation: 1,
  command: {
    executable: "git",
    arguments: ["status", "--short"],
    workingDirectory: ".",
  },
  sources: [source, { ...source, kind: "code" }],
  network: "none",
  secrets: [],
  limits: {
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
  },
  resultContractVersion: "command-result-v1",
};

test("Workbench review binds the thread, command, frozen workspace, base and displayed diff", async () => {
  const frozen = workbenchCommandRequestSchema.parse({
    version: "workbench-command-request-v1",
    requestedByUserId: id,
    threadId: id,
    request,
    baseChecksum: "a".repeat(64),
    worktreeChecksum: "b".repeat(64),
    reviewDiffChecksum: "c".repeat(64),
  });
  const digest = await digestWorkbenchCommandRequest(frozen);
  expect(
    await digestWorkbenchCommandRequest({
      ...frozen,
      requestedByUserId: crypto.randomUUID(),
    }),
  ).not.toBe(digest);
  for (const key of [
    "baseChecksum",
    "worktreeChecksum",
    "reviewDiffChecksum",
  ] as const) {
    expect(
      await digestWorkbenchCommandRequest({ ...frozen, [key]: "0".repeat(64) }),
    ).not.toBe(digest);
    await expect(
      digestWorkbenchCommandRequest({ ...frozen, [key]: "invalid" }),
    ).rejects.toThrow();
  }
  expect(
    await digestWorkbenchCommandRequest({
      ...frozen,
      threadId: crypto.randomUUID(),
    }),
  ).not.toBe(digest);
  const changed = commandRequestSchema.parse({
    ...request,
    command: { ...request.command, arguments: ["status"] },
  });
  expect(
    await digestWorkbenchCommandRequest({ ...frozen, request: changed }),
  ).not.toBe(digest);
  expect(commandRequestSchema.safeParse(frozen).success).toBe(false);
});

test("normalizes only bounded argv commands without changing their meaning", () => {
  const command = {
    executable: "node",
    arguments: ["-e", " console.log('hello') "],
    workingDirectory: ".",
  };
  expect(commandSchema.parse(command)).toEqual(command);
  for (const patch of [
    { executable: "/usr/bin/node" },
    { executable: "Node" },
    { executable: "a".repeat(65) },
    { arguments: Array(129).fill("") },
    { arguments: ["a\0b"] },
    { arguments: ["\u00e9".repeat(2049)] },
    { arguments: Array(8).fill("a".repeat(4096)) },
    { workingDirectory: "../app" },
    { workingDirectory: "/app" },
    { workingDirectory: "a//b" },
    { workingDirectory: "a/./b" },
    { workingDirectory: "a\\b" },
    { workingDirectory: "a\0b" },
    { workingDirectory: "\u00e9".repeat(513) },
    { environment: {} },
    { shell: "node -e code" },
  ])
    expect(
      commandSchema.safeParse({ ...command, ...patch }).success,
      JSON.stringify(patch),
    ).toBe(false);
  expect(
    commandSchema.parse({
      ...command,
      arguments: ["\u00e9".repeat(2048)],
      workingDirectory: "\u00e9".repeat(512),
    }),
  ).toBeDefined();
  expect(
    commandSchema.parse({ ...command, arguments: Array(128).fill("") }),
  ).toBeDefined();
  expect(
    commandSchema.parse({
      executable: "git",
      arguments: [...Array(7).fill("a".repeat(4096)), "a".repeat(4093)],
      workingDirectory: "src/app",
    }),
  ).toBeDefined();
});

test("pins unavailable sources explicitly and rejects incomplete or non-fixed authority", async () => {
  const unavailable = {
    kind: "code",
    availability: "unavailable",
    connectionId: null,
    sourceGeneration: null,
    snapshotId: null,
    revision: null,
  };
  expect(
    commandRequestSchema.parse({ ...request, sources: [source, unavailable] })
      .sources[1],
  ).toEqual(unavailable);
  expect(
    commandRequestSchema.parse({
      ...request,
      sources: [
        source,
        {
          ...unavailable,
          connectionId: id,
          sourceGeneration: 2,
          revision: "b".repeat(40),
        },
      ],
    }),
  ).toBeDefined();
  const invalid = [
    { version: "command-request-v2" },
    { resultContractVersion: "command-result-v2" },
    { network: "host" },
    { secrets: ["TOKEN"] },
    { environment: {} },
    { approval: true },
    { generation: 0 },
    { generation: Number.MAX_SAFE_INTEGER + 1 },
    { workspaceId: "workspace" },
    { sources: [source] },
    { sources: [source, source] },
    { sources: [source, { ...unavailable, connectionId: id }] },
    { sources: [source, { ...unavailable, snapshotId: id }] },
    {
      sources: [source, { ...source, kind: "code", revision: "a".repeat(41) }],
    },
    { sources: [source, { ...source, kind: "code", sourceGeneration: 0 }] },
    { sources: [source, { ...source, kind: "code", token: "secret" }] },
    { command: { ...request.command, policyDecision: "allow" } },
    { limits: { ...request.limits, extra: 1 } },
    ...Object.keys(request.limits).map((key) => ({
      limits: { ...request.limits, [key]: 2 },
    })),
  ];
  for (const patch of invalid) {
    const input = { ...request, ...patch };
    expect(
      commandRequestSchema.safeParse(input).success,
      JSON.stringify(patch),
    ).toBe(false);
    // Hashing must validate again even if an untrusted caller bypasses the type boundary.
    await expect(digestCommandRequest(input as never)).rejects.toThrow();
  }
});

test("every valid identity mutation changes the digest including Unicode and ordered arrays", async () => {
  const digest = await digestCommandRequest(
    commandRequestSchema.parse(request),
  );
  const otherId = "22222222-2222-4222-8222-222222222222";
  const mutations = [
    ...[
      "workspaceId",
      "analysisSessionId",
      "attemptId",
      "commandRequestId",
    ].map((key) => ({ [key]: otherId })),
    { generation: 2 },
    { command: { ...request.command, executable: "node" } },
    { command: { ...request.command, arguments: ["--short", "status"] } },
    { command: { ...request.command, arguments: ["\u00e9", '"\\\n'] } },
    { command: { ...request.command, workingDirectory: "src" } },
    { sources: [...request.sources].reverse() },
    ...[0, 1].flatMap((index) =>
      [
        { connectionId: otherId },
        { sourceGeneration: 2 },
        { snapshotId: otherId },
        { revision: "b".repeat(64) },
        { availability: "unavailable", snapshotId: null },
      ].map((patch) => ({
        sources: request.sources.map((pin, i) =>
          i === index ? { ...pin, ...patch } : pin,
        ),
      })),
    ),
  ];
  for (const patch of mutations)
    expect(
      await digestCommandRequest(
        commandRequestSchema.parse({ ...request, ...patch }),
      ),
    ).not.toBe(digest);
});

test("canonical identity has fixed keys and retains argv order independent of input key order", async () => {
  const canonical =
    '{"version":"command-request-v1","workspaceId":"11111111-1111-4111-8111-111111111111","analysisSessionId":"11111111-1111-4111-8111-111111111111","attemptId":"11111111-1111-4111-8111-111111111111","commandRequestId":"11111111-1111-4111-8111-111111111111","generation":1,"command":{"executable":"git","arguments":["status","--short"],"workingDirectory":"."},"sources":[{"kind":"context","availability":"available","connectionId":"11111111-1111-4111-8111-111111111111","sourceGeneration":1,"snapshotId":"11111111-1111-4111-8111-111111111111","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{"kind":"code","availability":"available","connectionId":"11111111-1111-4111-8111-111111111111","sourceGeneration":1,"snapshotId":"11111111-1111-4111-8111-111111111111","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}],"network":"none","secrets":[],"limits":{"profile":"isolated-command-v1","cpus":1,"memoryBytes":536870912,"processes":128,"workspaceBytes":1073741824,"wallTimeMs":300000,"stdoutBytes":10485760,"stderrBytes":10485760,"diffBytes":20971520,"changedFiles":10000},"resultContractVersion":"command-result-v1"}';
  const normalized = commandRequestSchema.parse(request);
  expect(canonicalizeCommandRequest(normalized)).toBe(canonical);
  const reordered = commandRequestSchema.parse({
    ...Object.fromEntries(Object.entries(request).reverse()),
    command: {
      workingDirectory: ".",
      arguments: ["status", "--short"],
      executable: "git",
    },
    sources: request.sources.map((pin) =>
      Object.fromEntries(Object.entries(pin).reverse()),
    ),
    limits: Object.fromEntries(Object.entries(request.limits).reverse()),
  });
  expect(canonicalizeCommandRequest(reordered)).toBe(canonical);
  const { createHash } = await import("node:crypto");
  expect(await digestCommandRequest(normalized)).toBe(
    createHash("sha256").update(canonical, "utf8").digest("hex"),
  );
  expect(await digestCommandRequest(reordered)).toBe(
    await digestCommandRequest(normalized),
  );
});

test("rejects trailing newlines in executable and revision and non-scalar Unicode", () => {
  for (const command of [
    { ...request.command, executable: "git\n" },
    { ...request.command, arguments: ["\ud800"] },
    { ...request.command, workingDirectory: "\udfff" },
  ])
    expect(commandSchema.safeParse(command).success).toBe(false);
  expect(
    commandRequestSchema.safeParse({
      ...request,
      sources: [
        source,
        { ...source, kind: "code", revision: `${source.revision}\n` },
      ],
    }).success,
  ).toBe(false);
  expect(
    commandSchema.parse({
      ...request.command,
      arguments: ["\u{1f600}", "\ufffd", "a\nb"],
    }).arguments,
  ).toEqual(["\u{1f600}", "\ufffd", "a\nb"]);
});

test("command decisions bind each outcome to its fixed version, rule, reason, and limits", () => {
  const base = { policyVersion: "command-policy-v1", limits: request.limits };
  for (const [outcome, ruleId, reason] of [
    ["allow", "command.git-read-only", "read_only_git"],
    [
      "approval_required",
      "command.local-tool-review",
      "local_tool_requires_review",
    ],
    [
      "approval_required",
      "command.git-local-review",
      "local_git_requires_review",
    ],
    ["deny", "command.invalid", "invalid_command_request"],
    ["deny", "command.executable-denied", "executable_not_permitted"],
    ["deny", "command.git-denied", "git_form_not_permitted"],
  ]) {
    const decision = { ...base, outcome, ruleId, reason };
    expect(commandPolicyDecisionSchema.parse(decision)).toEqual(decision);
    for (const patch of [
      { outcome: outcome === "allow" ? "deny" : "allow" },
      { ruleId: "unknown" },
      { reason: "unknown" },
      { policyVersion: "command-policy-v2" },
      { limits: { ...base.limits, cpus: 2 } },
      { approved: true },
    ])
      expect(
        commandPolicyDecisionSchema.safeParse({ ...decision, ...patch })
          .success,
      ).toBe(false);
  }
});
