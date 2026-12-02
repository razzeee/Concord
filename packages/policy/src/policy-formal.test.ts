import { describe, expect, test } from "vitest";
import { commandLimits, type Capability, type NormalizedCommandRequest, type WorkspaceAction, type WorkspaceRole } from "@concord/contracts";
import { decideCommand, decideWorkspaceAction, getWorkspaceActions } from "./index.js";

const ALL_ROLES: Array<WorkspaceRole | null> = [
  null,
  "owner",
  "product_contributor",
  "designer",
  "engineer",
  "reviewer",
  "viewer",
];

const ALL_CAPABILITIES: Capability[] = ["core", "product", "design", "delivery"];

const ALL_ACTIONS: WorkspaceAction[] = [
  "workspace.view",
  "workspace.setup",
  "members.manage",
  "repositories.manage",
  "product.use",
  "design.use",
  "delivery.use",
  "engineering.use",
  "reviews.manage",
];

const REQUIRED_CAPABILITY: Record<WorkspaceAction, Capability> = {
  "workspace.view": "core",
  "workspace.setup": "core",
  "members.manage": "core",
  "repositories.manage": "core",
  "product.use": "product",
  "design.use": "design",
  "delivery.use": "delivery",
  "engineering.use": "core",
  "reviews.manage": "core",
};

function powerset<T>(items: readonly T[]): T[][] {
  const result: T[][] = [[]];
  for (const item of items) {
    const size = result.length;
    for (let i = 0; i < size; i++) {
      result.push([...result[i]!, item]);
    }
  }
  return result;
}

const TEST_ID = "11111111-1111-4111-8111-111111111111";

function cmd(executable: string, args: string[]): NormalizedCommandRequest {
  return {
    version: "command-request-v1",
    workspaceId: TEST_ID,
    analysisSessionId: TEST_ID,
    attemptId: TEST_ID,
    commandRequestId: TEST_ID,
    generation: 1,
    command: { executable, arguments: args, workingDirectory: "." },
    sources: [
      { kind: "context", availability: "available", connectionId: TEST_ID, sourceGeneration: 1, snapshotId: TEST_ID, revision: "a".repeat(40) },
      { kind: "code", availability: "available", connectionId: TEST_ID, sourceGeneration: 1, snapshotId: TEST_ID, revision: "a".repeat(40) },
    ],
    network: "none",
    secrets: [],
    limits: commandLimits,
    resultContractVersion: "command-result-v1",
  } as NormalizedCommandRequest;
}

describe("Formal verification: RBAC + Capability authorization (exhaustive 1,008 states)", () => {
  const capabilitySubsets = powerset(ALL_CAPABILITIES);

  test("P1–P5 hold across every (role × capability subset × action) combination", () => {
    let checkedStates = 0;

    for (const role of ALL_ROLES) {
      for (const capabilities of capabilitySubsets) {
        for (const action of ALL_ACTIONS) {
          checkedStates++;
          const decision = decideWorkspaceAction(role, capabilities, action);

          // P1: No unauthenticated / non-member role is ever allowed
          if (role === null) {
            expect(decision, `role=null action=${action}`).toEqual({ outcome: "deny", reason: "membership_required" });
            continue;
          }

          // P2: Capability gating — no action is ever allowed without its required capability
          if (decision.outcome === "allow") {
            expect(
              capabilities.includes(REQUIRED_CAPABILITY[action]),
              `Allowed ${action} for ${role} without capability ${REQUIRED_CAPABILITY[action]}`,
            ).toBe(true);
          }

          // P3: Viewer is strictly read-only (only workspace.view)
          if (role === "viewer" && action !== "workspace.view") {
            expect(decision.outcome, `Viewer must never be allowed ${action}`).toBe("deny");
          }

          // P4: Owner is allowed every action whose required capability is enabled
          if (role === "owner") {
            const expected = capabilities.includes(REQUIRED_CAPABILITY[action]) ? "allow" : "deny";
            expect(decision.outcome, `Owner mismatch on ${action} with caps=${capabilities.join(",")}`).toBe(expected);
          }
        }

        // P5: getWorkspaceActions is sound and complete with respect to decideWorkspaceAction
        if (role !== null) {
          const allowed = getWorkspaceActions(role, capabilities);
          const expected = ALL_ACTIONS.filter(
            (action) => decideWorkspaceAction(role, capabilities, action).outcome === "allow",
          );
          expect([...allowed].sort()).toEqual([...expected].sort());
        }
      }
    }

    expect(checkedStates).toBe(ALL_ROLES.length * capabilitySubsets.length * ALL_ACTIONS.length);
  });
});

describe("Formal verification: Command sandbox policy (decideCommand)", () => {
  test("P6: No executable outside {git, node, npm, pnpm} is ever permitted", () => {
    const forbiddenExecutables = [
      "sh", "bash", "zsh", "dash", "fish", "python", "python3", "perl", "ruby",
      "curl", "wget", "nc", "ssh", "scp", "rsync", "rm", "mv", "cp", "chmod",
      "chown", "sudo", "su", "env", "xargs", "find", "tar", "docker", "podman",
      "/bin/sh", "/usr/bin/git", "./git", "../git", "GIT", "Node", "NPM", "PNPM", "",
    ];
    for (const executable of forbiddenExecutables) {
      const decision = decideCommand(cmd(executable, ["--version"]));
      expect(decision.outcome, `Executable ${JSON.stringify(executable)} must be denied`).toBe("deny");
    }
  });

  test("P7: node, npm, and pnpm are NEVER allowed unattended", () => {
    const argSamples = [
      ["--version"],
      ["-e", "process.exit(0)"],
      ["test"],
      ["run", "build"],
      ["install"],
    ];
    for (const executable of ["node", "npm", "pnpm"]) {
      for (const args of argSamples) {
        const decision = decideCommand(cmd(executable, args));
        expect(decision.outcome, `${executable} ${args.join(" ")} must not be unattended allow`).not.toBe("allow");
      }
    }
  });

  test("P8: Remote-touching, history-mutating, and config-injection git forms are ALWAYS denied", () => {
    const forbiddenSubcommands = [
      "push", "pull", "fetch", "clone", "remote", "submodule", "config", "daemon",
      "archive", "bundle", "send-email", "credential", "filter-branch", "gc",
      "fsck", "init", "commit", "merge", "rebase", "tag", "branch", "cherry-pick",
      "bisect", "worktree", "notes", "reflog", "stash",
    ];
    for (const sub of forbiddenSubcommands) {
      expect(decideCommand(cmd("git", [sub])).outcome, `git ${sub} must be denied`).toBe("deny");
      expect(decideCommand(cmd("git", [sub, "origin", "main"])).outcome, `git ${sub} origin main must be denied`).toBe("deny");
    }

    const injectionFlags = [
      ["-c", "core.sshCommand=sh", "status", "--short"],
      ["--git-dir=/tmp/evil", "status", "--short"],
      ["--work-tree=/", "status", "--short"],
      ["--exec-path=/tmp", "status", "--short"],
      ["diff", "--ext-diff"],
      ["diff", "--textconv"],
      ["diff", "--output=/tmp/pwn"],
      ["show", "--ext-diff", "HEAD"],
      ["log", "--format=%x00", "-1"],
      ["checkout", "HEAD~1", "--", "README.md"],
      ["reset", "--hard", "HEAD~1"],
      ["reset", "--hard", "origin/main"],
    ];
    for (const args of injectionFlags) {
      expect(decideCommand(cmd("git", args)).outcome, `git ${args.join(" ")} must be denied`).toBe("deny");
    }
  });

  test("P9: Path traversal, absolute paths, Windows drives, backslashes, and git pathspec magic are ALWAYS denied", () => {
    const maliciousPaths = [
      "..",
      "../secret",
      "a/../../etc/passwd",
      "./../secret",
      "/etc/passwd",
      "/",
      ":(glob)*",
      ":(top)README.md",
      ":!secret",
      ":",
      "C:/Windows/win.ini",
      "c:foo",
      "src\\..\\secret",
      "a//b",
      "",
    ];
    const pathSubcommands: Array<[string, string[]]> = [
      ["add", []],
      ["rm", ["-f"]],
      ["restore", ["--staged"]],
      ["checkout", []],
      ["status", ["--short"]],
      ["diff", ["--no-ext-diff"]],
      ["show", ["--stat"]],
      ["log", ["--oneline"]],
      ["ls-files", []],
    ];

    for (const [sub, baseFlags] of pathSubcommands) {
      for (const badPath of maliciousPaths) {
        const withSep = decideCommand(cmd("git", [sub, ...baseFlags, "--", badPath]));
        expect(withSep.outcome, `git ${sub} -- ${JSON.stringify(badPath)} must be denied`).toBe("deny");

        const positional = decideCommand(cmd("git", [sub, ...baseFlags, badPath]));
        expect(positional.outcome, `git ${sub} ${JSON.stringify(badPath)} must be denied`).toBe("deny");
      }
    }
  });

  test("P10: Unattended git grep rejects flag smuggling, oversize patterns, and extra operands", () => {
    const badGrepForms = [
      ["grep"],
      ["grep", "-e", "foo"],
      ["grep", "-f", "/etc/passwd"],
      ["grep", "--open-files-in-pager=sh", "foo"],
      ["grep", "-i"],
      ["grep", "a".repeat(257)],
      ["grep", "foo", "bar"],
      ["grep", "foo", "--", "/etc/passwd"],
    ];
    for (const args of badGrepForms) {
      expect(decideCommand(cmd("git", args)).outcome, `git ${args.join(" ")} must not be allow`).not.toBe("allow");
    }

    // Positive control: bounded non-flag git grep IS allowed
    expect(decideCommand(cmd("git", ["grep", "decideCommand"])).outcome).toBe("allow");
  });
});
