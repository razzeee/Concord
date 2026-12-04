import {
  commandLimits,
  commandRequestSchema,
  type CommandPolicyDecision,
  type NormalizedCommandRequest,
} from "@concord/contracts";

const readOnlyGitForms = [
  ["status", "--short"],
  ["diff", "--no-ext-diff", "--no-textconv"],
  ["show", "--no-ext-diff", "--no-textconv", "--stat", "HEAD"],
  ["log", "--oneline", "-20"],
  ["ls-files"],
];

const localGitOptions = new Map<string, readonly string[]>([
  ["add", ["-A", "--all", "-u", "--update", "-n", "--dry-run"]],
  ["rm", ["-f", "--force", "-r", "--cached", "-n", "--dry-run"]],
  ["mv", ["-f", "--force", "-n", "--dry-run"]],
  ["restore", ["--staged", "--worktree"]],
  ["checkout", []],
  ["clean", ["-f", "--force", "-n", "--dry-run", "-d", "-fd", "-nd"]],
  [
    "status",
    [
      "--short",
      "-s",
      "--porcelain",
      "--branch",
      "-b",
      "--ignored",
      "--untracked-files=all",
      "--untracked-files=no",
    ],
  ],
  [
    "ls-files",
    [
      "--stage",
      "-s",
      "--cached",
      "--deleted",
      "--modified",
      "--others",
      "--exclude-standard",
      "-z",
    ],
  ],
  [
    "diff",
    [
      "--no-ext-diff",
      "--no-textconv",
      "--stat",
      "--cached",
      "--staged",
      "--name-only",
      "--name-status",
      "--check",
    ],
  ],
  [
    "show",
    [
      "--no-ext-diff",
      "--no-textconv",
      "--stat",
      "--oneline",
      "--name-only",
      "--name-status",
    ],
  ],
  [
    "log",
    [
      "--oneline",
      "--stat",
      "--name-only",
      "--name-status",
      "--no-ext-diff",
      "--no-textconv",
    ],
  ],
]);

export function decideCommand(
  request: NormalizedCommandRequest,
): CommandPolicyDecision {
  const parsed = commandRequestSchema.safeParse(request);
  if (!parsed.success) {
    return {
      outcome: "deny",
      policyVersion: "command-policy-v1",
      ruleId: "command.invalid",
      reason: "invalid_command_request",
      limits: commandLimits,
    } as const;
  }
  const { executable, arguments: args } = parsed.data.command;
  if (["node", "npm", "pnpm"].includes(executable)) {
    return {
      outcome: "approval_required",
      policyVersion: "command-policy-v1",
      ruleId: "command.local-tool-review",
      reason: "local_tool_requires_review",
      limits: commandLimits,
    } as const;
  }
  if (executable === "git") {
    const pattern = args[1];
    if (
      readOnlyGitForms.some(
        (form) =>
          form.length === args.length &&
          form.every((arg, index) => arg === args[index]),
      ) ||
      (args.length === 2 &&
        args[0] === "grep" &&
        pattern !== undefined &&
        !pattern.startsWith("-") &&
        new TextEncoder().encode(pattern).byteLength <= 256)
    ) {
      return {
        outcome: "allow",
        policyVersion: "command-policy-v1",
        ruleId: "command.git-read-only",
        reason: "read_only_git",
        limits: commandLimits,
      } as const;
    }
    const subcommand = args[0] ?? "";
    const options = localGitOptions.get(subcommand);
    const separator = args.indexOf("--");
    const operands = args.slice(1, separator === -1 ? undefined : separator);
    const positionalPaths = [
      "add",
      "rm",
      "mv",
      "restore",
      "clean",
      "status",
      "ls-files",
    ].includes(subcommand);
    const flags = positionalPaths
      ? operands.filter((operand) => operand.startsWith("-"))
      : operands;
    const paths = separator === -1 ? [] : args.slice(separator + 1);
    if (positionalPaths)
      paths.push(...operands.filter((operand) => !operand.startsWith("-")));
    // After -- these operands are paths, not options or remote names. Exclude
    // pathspec magic as well as absolute and traversing paths.
    const localPaths =
      (separator === -1 || paths.length > 0) &&
      paths.every((path) => {
        if (
          path.startsWith("/") ||
          path.startsWith(":") ||
          /^[a-zA-Z]:/.test(path) ||
          path.includes("\\")
        )
          return false;
        const relative = path.replace(/^\.\//, "").replace(/\/$/, "");
        return relative
          .split("/")
          .every((segment) => segment !== "" && segment !== "..");
      });
    const safeFlags =
      options !== undefined &&
      flags.every(
        (flag) =>
          options.includes(flag) ||
          (["diff", "show", "log"].includes(subcommand) && flag === "HEAD") ||
          (subcommand === "log" && /^-[1-9][0-9]{0,3}(?![\s\S])/.test(flag)),
      );
    const localForm =
      safeFlags &&
      localPaths &&
      (["status", "ls-files", "diff", "show", "log"].includes(subcommand) ||
        (subcommand === "add" &&
          (paths.length > 0 ||
            flags.some((flag) =>
              ["-A", "--all", "-u", "--update"].includes(flag),
            ))) ||
        (["rm", "restore", "checkout"].includes(subcommand) &&
          paths.length > 0) ||
        (subcommand === "mv" && paths.length === 2) ||
        (subcommand === "clean" &&
          flags.some((flag) =>
            ["-f", "--force", "-n", "--dry-run", "-fd", "-nd"].includes(flag),
          )));
    const localReset =
      args.length === 3 &&
      subcommand === "reset" &&
      ["--hard", "--mixed", "--soft"].includes(args[1] ?? "") &&
      args[2] === "HEAD";
    if (localForm || localReset) {
      return {
        outcome: "approval_required",
        policyVersion: "command-policy-v1",
        ruleId: "command.git-local-review",
        reason: "local_git_requires_review",
        limits: commandLimits,
      } as const;
    }
    return {
      outcome: "deny",
      policyVersion: "command-policy-v1",
      ruleId: "command.git-denied",
      reason: "git_form_not_permitted",
      limits: commandLimits,
    } as const;
  }
  return {
    outcome: "deny",
    policyVersion: "command-policy-v1",
    ruleId: "command.executable-denied",
    reason: "executable_not_permitted",
    limits: commandLimits,
  } as const;
}
