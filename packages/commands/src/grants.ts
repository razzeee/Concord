import type { Command } from "@concord/contracts";

export interface CommandGrantPattern {
  executable: string;
  commandPrefix: string[];
  matchKey: string;
  commandPattern: string;
}

function isPositionalToken(value: string | undefined): value is string {
  return value !== undefined && value.length > 0 && !value.startsWith("-");
}

export function deriveCommandGrantPattern(
  command: Command,
): CommandGrantPattern {
  const { executable, arguments: args } = command;
  const commandPrefix: string[] = [];

  if (executable === "pnpm" || executable === "npm") {
    if (
      (args[0] === "run" || args[0] === "exec") &&
      isPositionalToken(args[1])
    ) {
      commandPrefix.push(args[0], args[1]);
    } else if (isPositionalToken(args[0])) {
      commandPrefix.push(args[0]);
    }
  } else if (isPositionalToken(args[0])) {
    commandPrefix.push(args[0]);
  }

  return {
    executable,
    commandPrefix,
    matchKey: JSON.stringify([executable, ...commandPrefix]),
    commandPattern: [executable, ...commandPrefix].join(" "),
  };
}

export function matchesCommandGrant(
  command: Command,
  grant: { executable: string; commandPrefix: readonly string[] },
): boolean {
  if (command.executable !== grant.executable) return false;
  return grant.commandPrefix.every(
    (token, index) => command.arguments[index] === token,
  );
}
