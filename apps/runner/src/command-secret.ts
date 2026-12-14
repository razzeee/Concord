import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { commandBodyDigest } from "@concord/commands/protocol";
import {
  commandExecutionRequestSchema,
  digestCommandRequest,
  type CommandExecutionRequest,
} from "@concord/contracts";

// This directory is provisioned read-only by the operator in the runner
// namespace. Never resolve a requested name against the runner environment.
export function createSecretDelivery(
  db: DatabaseSync,
  root = "/run/concord-command-secrets",
  consumePrivate?: (
    decisionId: string,
    operationId: string,
    digest: string,
  ) => Promise<Buffer | null>,
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS secret_uses (execution TEXT PRIMARY KEY, operation TEXT NOT NULL UNIQUE, review TEXT NOT NULL UNIQUE, digest TEXT NOT NULL)",
  );
  const claim = db.prepare(
    "INSERT OR IGNORE INTO secret_uses VALUES (?,?,?,?)",
  );
  return async (
    body: CommandExecutionRequest,
    deliver: (bytes: number[]) => Promise<void>,
  ) => {
    const request = commandExecutionRequestSchema.parse(body);
    const grant = request.secretGrant;
    if (
      !grant ||
      (await digestCommandRequest(request.command)) !== grant.commandDigest ||
      Date.parse(grant.expiresAt) <= Date.now()
    )
      throw Error("command_secret_unavailable");
    const claimOnce = () =>
      claim.run(
        request.executionId,
        grant.operationId,
        grant.reviewId,
        grant.commandDigest,
      ).changes;
    if (grant.name === null) {
      if (!consumePrivate || !claimOnce())
        throw Error("command_secret_unavailable");
      const bytes = await consumePrivate(
        request.policyDecisionId,
        grant.operationId,
        commandBodyDigest(JSON.stringify(request)),
      );
      if (!bytes) throw Error("command_secret_unavailable");
      const payload = [...bytes];
      bytes.fill(0);
      try {
        if (
          !payload.length ||
          payload.length > 8192 ||
          Date.parse(grant.expiresAt) <= Date.now()
        )
          throw Error("command_secret_unavailable");
        await deliver(payload);
      } finally {
        payload.fill(0);
      }
      return;
    }
    const directoryFlags =
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    await using base = await open(root, directoryFlags);
    await using workspace = await open(
      `/proc/self/fd/${base.fd}/${request.command.workspaceId}`,
      directoryFlags,
    );
    await using file = await open(
      `/proc/self/fd/${workspace.fd}/${grant.name}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 8192)
      throw Error("command_secret_unavailable");
    const bytes = Buffer.alloc(stat.size + 1);
    try {
      const { bytesRead } = await file.read(bytes);
      if (
        bytesRead !== stat.size ||
        Date.parse(grant.expiresAt) <= Date.now() ||
        !claimOnce()
      )
        throw Error("command_secret_unavailable");
      const payload = [...bytes.subarray(0, bytesRead)];
      try {
        await deliver(payload);
      } finally {
        payload.fill(0);
      }
    } finally {
      bytes.fill(0);
    }
  };
}
