import { get } from "node:https";
import { DatabaseSync } from "node:sqlite";
import {
  digestCommandRequest,
  type CommandDestinationResponse,
  type CommandExecutionRequest,
} from "@concord/contracts";

// The workload has no IP interface. Its supervisor relays URLs, never socket
// options, DNS settings, proxy headers or credentials, over the control link.
export function createDestinationReader(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS destination_uses (operation TEXT PRIMARY KEY, digest TEXT NOT NULL, review TEXT NOT NULL UNIQUE)",
  );
  const spend = db.prepare(
    "INSERT OR IGNORE INTO destination_uses VALUES (?,?,?)",
  );
  return async (
    request: CommandExecutionRequest,
    target: string,
    signal: AbortSignal,
  ) => {
    const grant = request.destinationGrant;
    const url = URL.parse(target);
    if (
      !grant ||
      grant.operationId !== request.executionOperationId ||
      grant.commandDigest !== request.commandDigest ||
      grant.commandDigest !== (await digestCommandRequest(request.command)) ||
      grant.reviewId !== request.reviewId ||
      !url ||
      url.protocol !== "https:" ||
      url.origin !== grant.origin ||
      url.username ||
      url.password ||
      target.length > 4096 ||
      signal.aborted
    )
      return { status: 403 };
    const remaining = Date.parse(grant.expiresAt) - Date.now();
    if (
      !(remaining > 0) ||
      !spend.run(grant.operationId, grant.commandDigest, grant.reviewId).changes
    )
      return { status: 403 };
    // Commit consumption before DNS or TLS. A crash or ambiguous response
    // cannot repeat an external request. Native HTTPS never follows redirects.
    return new Promise<CommandDestinationResponse>((resolve) => {
      const outbound = get(
        url,
        {
          agent: false,
          rejectUnauthorized: true,
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(Math.min(remaining, 10_000)),
          ]),
        },
        (response) => {
          let length = 0;
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => {
            length += chunk.length;
            if (length > 32_768)
              outbound.destroy(new Error("response too large"));
            else chunks.push(chunk);
          });
          response.on("error", () => resolve({ status: 502 }));
          response.on("end", () =>
            resolve({
              status: response.statusCode!,
              bytes: Array.from(Buffer.concat(chunks)),
            }),
          );
        },
      );
      outbound.on("error", () => resolve({ status: 502 }));
    });
  };
}
