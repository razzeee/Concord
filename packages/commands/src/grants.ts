import type { Command, WorkbenchCapture } from "@concord/contracts";
import {
  commandRequests,
  workbenchCommandGrants,
  type createDatabase,
} from "@concord/database";
import { and, asc, eq, isNull } from "drizzle-orm";
import { matchesRecordedRequest } from "./workbench-capture.js";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export async function matchingThreadGrant(
  tx: Transaction,
  workspaceId: string,
  capture: WorkbenchCapture,
  command: Command,
  grantId?: string,
) {
  const candidates = await tx
    .select({ grant: workbenchCommandGrants, source: commandRequests })
    .from(workbenchCommandGrants)
    .innerJoin(
      commandRequests,
      eq(commandRequests.id, workbenchCommandGrants.sourceCommandId),
    )
    .where(
      and(
        eq(workbenchCommandGrants.workspaceId, workspaceId),
        eq(workbenchCommandGrants.threadId, capture.threadId),
        eq(workbenchCommandGrants.executable, command.executable),
        isNull(workbenchCommandGrants.revokedAt),
        grantId === undefined
          ? undefined
          : eq(workbenchCommandGrants.id, grantId),
        eq(commandRequests.workspaceId, workspaceId),
        eq(commandRequests.workbenchCapture, capture),
      ),
    )
    .orderBy(asc(workbenchCommandGrants.createdAt))
    .for("share");
  for (const { grant, source } of candidates) {
    if (
      matchesCommandGrant(command, grant) &&
      (await matchesRecordedRequest(source, source.request))
    )
      return grant;
  }
  return null;
}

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
