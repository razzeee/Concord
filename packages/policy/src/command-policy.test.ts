import { expect, test } from "vitest";
import { commandLimits, commandRequestSchema } from "@concord/contracts";
import { decideCommand } from "./index.js";

const id = "11111111-1111-4111-8111-111111111111";
function request(executable: string, args: string[]) {
  return commandRequestSchema.parse({
    version: "command-request-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    generation: 1,
    command: { executable, arguments: args, workingDirectory: "." },
    sources: ["context", "code"].map((kind) => ({
      kind,
      availability: "available",
      connectionId: id,
      sourceGeneration: 1,
      snapshotId: id,
      revision: "a".repeat(40),
    })),
    network: "none",
    secrets: [],
    limits: commandLimits,
    resultContractVersion: "command-result-v1",
  });
}

test("denies unknown and prohibited executables with stable pure decisions", () => {
  for (const executable of [
    "sh",
    "bash",
    "dash",
    "zsh",
    "curl",
    "wget",
    "ssh",
    "scp",
    "docker",
    "podman",
    "sudo",
    "su",
    "python",
    "env",
    "unknown",
  ]) {
    const input = request(executable, []);
    const before = structuredClone(input);
    const expected = {
      outcome: "deny",
      policyVersion: "command-policy-v1",
      ruleId: "command.executable-denied",
      reason: "executable_not_permitted",
      limits: commandLimits,
    };
    expect(decideCommand(input)).toEqual(expected);
    expect(decideCommand(input)).toEqual(expected);
    expect(input).toEqual(before);
  }
});

test("denies malformed authority before any executable rule even across an untyped boundary", () => {
  const input = request("node", ["-e", "code"]);
  for (const patch of [
    { network: "host" },
    { secrets: ["TOKEN"] },
    { limits: { ...commandLimits, cpus: 2 } },
    { environment: { TOKEN: "secret" } },
    { version: "command-request-v2" },
    { command: { ...input.command, executable: "/usr/bin/node" } },
    { command: { ...input.command, workingDirectory: "../host" } },
    { command: { ...input.command, arguments: ["a".repeat(4097)] } },
  ])
    expect(decideCommand({ ...input, ...patch } as never)).toEqual({
      outcome: "deny",
      policyVersion: "command-policy-v1",
      ruleId: "command.invalid",
      reason: "invalid_command_request",
      limits: commandLimits,
    });
  expect(decideCommand(null as never).outcome).toBe("deny");
});

test("requires review for known mutation tools and explicit local Git mutations", () => {
  for (const executable of ["node", "npm", "pnpm"]) {
    expect(
      decideCommand(
        request(
          executable,
          executable === "node"
            ? [
                "-e",
                "require('node:fs').writeFileSync('concord-analysis.txt', 'task')",
              ]
            : ["test"],
        ),
      ),
    ).toEqual({
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    });
  }
  for (const args of [
    ["add", "--", "./src/app.ts"],
    ["add", "--", "."],
    ["add", "-A"],
    ["add", "--all"],
    ["add", "-u"],
    ["rm", "--", "./old.ts"],
    ["mv", "--", "./old.ts", "./new.ts"],
    ["restore", "--", "./src/app.ts"],
    ["checkout", "--", "./src/app.ts"],
    ["reset", "--hard", "HEAD"],
    ["reset", "--mixed", "HEAD"],
    ["reset", "--soft", "HEAD"],
    ["clean", "-fd"],
  ])
    expect(decideCommand(request("git", args)), JSON.stringify(args)).toEqual({
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-local-review",
      reason: "local_git_requires_review",
      limits: commandLimits,
    });
});

test("allows only the six exact read-only Git forms", () => {
  for (const args of [
    ["status", "--short"],
    ["diff", "--no-ext-diff", "--no-textconv"],
    ["show", "--no-ext-diff", "--no-textconv", "--stat", "HEAD"],
    ["log", "--oneline", "-20"],
    ["grep", "checkout"],
    ["grep", ""],
    ["grep", "\u00e9".repeat(128)],
    ["ls-files"],
  ])
    expect(decideCommand(request("git", args))).toEqual({
      outcome: "allow",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-read-only",
      reason: "read_only_git",
      limits: commandLimits,
    });
  for (const args of [
    [],
    ["grep"],
    ["grep", "-e"],
    ["grep", "\u00e9".repeat(129)],
    ["grep", "pattern", "HEAD"],
  ])
    expect(
      decideCommand(request("git", args)).outcome,
      JSON.stringify(args),
    ).toBe("deny");
});

test("requires review for ordinary local paths and safe read-only variations", () => {
  for (const args of [
    ["add", "src/app.ts"],
    ["rm", "old.txt"],
    ["mv", "old.txt", "new.txt"],
    ["restore", "my file.txt"],
    ["clean", "-fd", "build"],
    ["ls-files", "--stage", "src/app.ts"],
    ["add", "--", "src/app.ts"],
    ["restore", "--", "./my file.txt"],
    ["clean", "-fd", "--", "./build"],
    [
      "add",
      "--",
      "origin",
      "upstream",
      "origin/main",
      "refs/remotes/custom/main",
    ],
    [
      "add",
      "--",
      "\u00e9tudes/my file.txt",
      "host:repo",
      "./file\n",
      "--ext-diff",
    ],
    ["add", "-A", "--", "src/"],
    ["rm", "--cached", "--", "old file.txt"],
    ["mv", "--", "old file.txt", "new file.txt"],
    ["restore", "--staged", "--", "src/app.ts"],
    ["checkout", "--", "src/app.ts"],
    ["clean", "-n", "-d", "--", "build"],
    ["status"],
    ["status", "--short", "--ignored"],
    ["status", "--porcelain", "--", "src"],
    ["ls-files", "--stage"],
    ["ls-files", "--cached", "--", "my file.txt"],
    ["diff"],
    ["diff", "--no-textconv", "--no-ext-diff"],
    ["diff", "--cached", "--stat", "--", "src"],
    ["show", "--stat", "HEAD"],
    ["log", "--oneline", "-21"],
  ])
    expect(decideCommand(request("git", args)), JSON.stringify(args)).toEqual({
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-local-review",
      reason: "local_git_requires_review",
      limits: commandLimits,
    });
});

test("never reviews Git transports, remote operands, config overrides, helpers, or option abbreviations", () => {
  const denied = [
    ...[
      "clone",
      "fetch",
      "pull",
      "push",
      "remote",
      "submodule",
      "credential",
      "config",
      "daemon",
      "upload-pack",
      "receive-pack",
      "archive",
      "difftool",
      "mergetool",
      "maintenance",
      "gc",
      "alias",
      "commit",
      "branch",
    ].map((subcommand) => [subcommand]),
    ...[
      "origin",
      "upstream",
      "arbitrary-remote",
      "origin/main",
      "refs/remotes/custom/main",
      "https://example.com/repo",
      "ssh://host/repo",
      "file:///repo",
      "git@host:repo",
      "host:repo",
      "ext::sh command",
      "/repo",
      "../repo",
      ":(top)file",
      "./../repo",
      "./a//b",
    ].flatMap((operand) => [
      ["reset", "--hard", operand],
      ["checkout", operand],
      ["restore", "--source", operand, "--", "./file"],
      ["log", operand],
    ]),
    ...[
      "/repo",
      "../repo",
      "src/../../repo",
      ":(top)file",
      ":/file",
      "./../repo",
      "./a//b",
      "C:/repo",
      "src\\file",
      "https://host/repo",
    ].flatMap((path) => [
      ["add", "--", path],
      ["restore", "--", path],
      ["clean", "-fd", "--", path],
      ["status", "--", path],
    ]),
    ...[
      "-c",
      "-ccore.sshCommand=sh",
      "--config-env=core.sshCommand=EVIL",
      "--git-dir=/host",
      "--work-tree=/host",
      "-C",
      "--exec-path=/tmp",
      "--namespace=other",
      "--bare",
      "--no-pager",
    ].map((option) => [option, "status", "--short"]),
    ...[
      "--ext-diff",
      "--textconv",
      "--no-index",
      "--output=/host",
      "--exec=sh",
      "--upload-pack=sh",
      "--receive-pack=sh",
      "--config=credential.helper=sh",
      "--recurse-submodules",
      "--pathspec-from-file=paths",
      "--pathspec-file-nul",
      "--src-prefix=https://host",
      "--source=origin/main",
      "--orphan=branch",
      "--conflict=diff3",
      "--wor",
      "--git-d",
    ].flatMap((option) => [
      ["diff", "--no-ext-diff", "--no-textconv", option],
      ["add", option, "--", "./file"],
      ["restore", option, "--", "./file"],
      ["status", option],
      ["ls-files", option],
    ]),
    ["mv", "--", "./one"],
    ["mv", "--", "./one", "./two", "./three"],
    ["add", "--"],
    ["reset", "--hard", "HEAD", "--recurse-submodules"],
    ["status", "--sta"],
    ["ls-files", "--sta"],
  ];
  for (const args of denied)
    expect(decideCommand(request("git", args)), JSON.stringify(args)).toEqual({
      outcome: "deny",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-denied",
      reason: "git_form_not_permitted",
      limits: commandLimits,
    });
});
