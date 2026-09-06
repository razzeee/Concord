import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { commandCancellationRequestSchema, commandExecutionRequestSchema, commandExecutionResponseSchema, commandNotStartedSchema, commandResultSchema, commandVerificationOutcomeSchema, digestCommandRequest, type CommandCancellationRequest, type CommandExecutionRequest, type CommandResult } from "@concord/contracts";
import { verifyCommandSignature } from "@concord/commands/protocol";

// Runtime implementations must reconcile by executionOperationId after a crash.
// Resolving execute means artifacts and cleanup are complete, not just process exit.
export interface CommandRuntime {
  available(): Promise<boolean>;
  recover(request: CommandExecutionRequest, verificationDigest: string): Promise<CommandResult | null>;
  execute(request: CommandExecutionRequest, verificationDigest: string): Promise<CommandResult>;
  // Reconcile a denied re-verification under the runtime's launch lock. Fence
  // future creation, but leave an existing sandbox available for collection.
  // not_started has the same authoritative meaning as for cancel below.
  fenceStart(request: CommandExecutionRequest): Promise<{ state: "not_started" | "started" | "unknown" }>;
  // not_started is an authoritative, durable fence: no sandbox was ever
  // created, no launch is in flight, and future same-operation launch is barred.
  // unknown is retryable and must never be interpreted as absence of a sandbox.
  cancel(request: CommandCancellationRequest): Promise<{ state: "not_started" | "started" | "unknown" }>;
}
export type CommandRunnerOptions = { signingKeys: Record<string, string>; runtime?: CommandRuntime; verifyDecision?: (decisionId: string, operationId: string, signedBodyDigest: string) => Promise<unknown> };

export async function registerCommandRoutes(app: FastifyInstance, root: string, options?: CommandRunnerOptions) {
  await mkdir(join(root, "command-state"), { recursive: true, mode: 0o700 });
  const state = new DatabaseSync(join(root, "command-state", "operations.sqlite"));
  state.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, action TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL, verification_digest TEXT, result TEXT)");
  app.addHook("onClose", async () => { state.close(); });
  const active = new Map<string, Promise<unknown>>();
  function recordNotStarted(executionOperationId: string, reason: "cancelled") {
    const execution = state.prepare("SELECT body, digest FROM operations WHERE id = ? AND action = 'execute'").get(executionOperationId) as { body: string; digest: string } | undefined;
    if (!execution) return;
    const original = commandExecutionRequestSchema.parse(JSON.parse(execution.body));
    const result = commandNotStartedSchema.parse({ version: "command-not-started-v1", executionOperationId, commandDigest: original.commandDigest, signedBodyDigest: execution.digest, reason });
    state.prepare("UPDATE operations SET result = ? WHERE id = ? AND result IS NULL").run(JSON.stringify(result), executionOperationId);
  }
  const available = async () => Boolean(options?.verifyDecision && options.runtime && Object.keys(options.signingKeys).length && await options.runtime.available().catch(() => false));
  app.get("/capabilities", async () => { const execution = await available(); return { execution, reason: execution ? "ready" : "runtime_not_provisioned" }; });
  await app.register(async (commands) => {
    commands.removeContentTypeParser("application/json");
    commands.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => done(null, body));
    for (const action of ["execute", "cancel"] as const) {
      const route = action === "execute" ? "/commands/executions" : "/commands/executions/:executionOperationId/cancel";
      commands.post(route, async (request, reply) => {
        const raw = request.body;
        if (typeof raw !== "string") return reply.code(400).send({ error: { code: "invalid_request" } });
        let body: CommandExecutionRequest | CommandCancellationRequest;
        try { body = action === "execute" ? commandExecutionRequestSchema.parse(JSON.parse(raw)) : commandCancellationRequestSchema.parse(JSON.parse(raw)); }
        catch { return reply.code(400).send({ error: { code: "invalid_request" } }); }
        let auth: ReturnType<typeof verifyCommandSignature>;
        try { auth = verifyCommandSignature({ ...body, body: raw, method: request.method, route: request.url }, request.headers, options?.signingKeys ?? {}); }
        catch { return reply.code(401).send({ error: { code: "command_authentication_failed" } }); }
        try { state.prepare("INSERT INTO nonces(nonce) VALUES (?)").run(auth.nonce); }
        catch { return reply.code(409).send({ error: { code: "command_nonce_reused" } }); }
        if (body.version === "command-cancellation-v1") {
          const execution = state.prepare("SELECT body FROM operations WHERE id = ? AND action = 'execute'").get(body.executionOperationId) as { body: string } | undefined;
          const original = execution ? commandExecutionRequestSchema.parse(JSON.parse(execution.body)) : null;
          if (original && (original.commandDigest !== body.commandDigest || original.policyDecisionId !== body.policyDecisionId)) return reply.code(409).send({ error: { code: "command_operation_conflict" } });
        }
        state.prepare("INSERT OR IGNORE INTO operations(id, execution_id, action, digest, body) VALUES (?, ?, ?, ?, ?)").run(body.requestOperationId, body.executionOperationId, action, auth.bodyDigest, raw);
        const prior = state.prepare("SELECT * FROM operations WHERE id = ?").get(body.requestOperationId) as { digest: string; action: string; result: string | null; verification_digest: string | null };
        if (prior.digest !== auth.bodyDigest || prior.action !== action) return reply.code(409).send({ error: { code: "command_operation_conflict" } });
        if (prior?.result) return JSON.parse(prior.result) as unknown;
        if (body.version === "command-execution-v1") {
          const cancellation = state.prepare("SELECT body FROM operations WHERE execution_id = ? AND action = 'cancel' AND json_extract(result, '$.started') = 0").get(body.executionOperationId) as { body: string } | undefined;
          if (cancellation) {
            const stop = commandCancellationRequestSchema.parse(JSON.parse(cancellation.body));
            if (stop.commandDigest !== body.commandDigest || stop.policyDecisionId !== body.policyDecisionId) return reply.code(409).send({ error: { code: "command_operation_conflict" } });
            recordNotStarted(body.executionOperationId, "cancelled");
            const terminal = state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string };
            return JSON.parse(terminal.result) as unknown;
          }
        }
        if (body.version === "command-cancellation-v1") {
          const execution = state.prepare("SELECT verification_digest, result FROM operations WHERE id = ? AND action = 'execute'").get(body.executionOperationId) as { verification_digest: string | null; result: string | null } | undefined;
          if (execution?.result) {
            const terminal = commandExecutionResponseSchema.parse(JSON.parse(execution.result));
            const result = { accepted: true, started: terminal.version === "command-result-v1" };
            state.prepare("UPDATE operations SET result = ? WHERE id = ?").run(JSON.stringify(result), body.requestOperationId);
            return result;
          }
          if (!execution?.verification_digest) {
            const result = { accepted: true, started: false };
            state.prepare("UPDATE operations SET result = ? WHERE id = ?").run(JSON.stringify(result), body.requestOperationId);
            recordNotStarted(body.executionOperationId, "cancelled");
            return result;
          }
        }
        const cached = state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string | null };
        if (cached.result) return JSON.parse(cached.result) as unknown;
        if (!active.has(body.requestOperationId)) {
          const work = (async () => {
            let result: unknown;
            if (body.version === "command-execution-v1") {
              if (await digestCommandRequest(body.command) !== body.commandDigest) throw new Error("command_digest_mismatch");
              // Recovery cannot create a sandbox. It may collect an existing
              // operation after cancellation or access changed during execution.
              const revocationId = `revocation:${body.executionOperationId}`;
              const revoked = state.prepare("SELECT id FROM operations WHERE id = ? AND action = 'revoke'").get(revocationId);
              let recovered = prior.verification_digest ? await options!.runtime!.recover(body, prior.verification_digest) : null;
              let verification = recovered ? { verified: true as const, verificationDigest: prior.verification_digest! } : revoked ? { verified: false as const } : commandVerificationOutcomeSchema.parse(await options!.verifyDecision!(body.policyDecisionId, body.executionOperationId, auth.bodyDigest));
              if (!verification.verified) {
                // This private, non-UUID identity cannot collide with a signed
                // request. Keep the revocation across crashes and access changes.
                state.prepare("INSERT OR IGNORE INTO operations(id, execution_id, action, digest, body) VALUES (?, ?, 'revoke', ?, ?)").run(revocationId, body.executionOperationId, auth.bodyDigest, raw);
                const rejected = commandNotStartedSchema.parse({ version: "command-not-started-v1", executionOperationId: body.executionOperationId, commandDigest: body.commandDigest, signedBodyDigest: auth.bodyDigest, reason: "verification_denied" });
                // Absence of a durable grant proves execute was never called.
                // Persist the rejection atomically against concurrent grants.
                state.prepare("UPDATE operations SET result = ? WHERE id = ? AND verification_digest IS NULL AND result IS NULL").run(JSON.stringify(rejected), body.requestOperationId);
                const terminal = state.prepare("SELECT result, verification_digest FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string | null; verification_digest: string | null };
                if (terminal.result) return JSON.parse(terminal.result) as unknown;
                if (!terminal.verification_digest) throw new Error("command_runtime_state_unresolved");
                const fenced = await options!.runtime!.fenceStart(body);
                if (fenced.state === "not_started") {
                  state.prepare("UPDATE operations SET result = ? WHERE id = ? AND result IS NULL").run(JSON.stringify(rejected), body.requestOperationId);
                  return JSON.parse((state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string }).result) as unknown;
                }
                if (fenced.state !== "started") throw new Error("command_runtime_state_unresolved");
                recovered = await options!.runtime!.recover(body, terminal.verification_digest);
                if (!recovered) throw new Error("command_runtime_collection_pending");
                // A real prior execution retains its original attestation for
                // collection only. Denial never authorizes another execute call.
                verification = { verified: true, verificationDigest: terminal.verification_digest };
              }
              // Readiness gates allocation, not historical recovery, explicit
              // denial, or the runtime's authoritative cancellation fence.
              if (!recovered && !await available()) throw new Error("runtime_unavailable");
              const granted = recovered ? null : state.prepare("UPDATE operations SET verification_digest = ? WHERE id = ? AND result IS NULL AND NOT EXISTS (SELECT 1 FROM operations stop WHERE stop.execution_id = ? AND stop.action IN ('cancel', 'revoke'))").run(verification.verificationDigest, body.requestOperationId, body.executionOperationId);
              if (granted && Number(granted.changes) === 0) {
                const terminal = state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string | null };
                if (terminal.result) return JSON.parse(terminal.result) as unknown;
                throw new Error("command_cancelled_before_start");
              }
              result = commandResultSchema.parse(recovered ?? await options!.runtime!.execute(body, verification.verificationDigest));
              const receipt = result as CommandResult;
              if (receipt.executionOperationId !== body.executionOperationId || receipt.commandDigest !== body.commandDigest || receipt.verificationDigest !== verification.verificationDigest) throw new Error("invalid_result");
              for (const artifact of [receipt.stdout.artifact, receipt.stderr.artifact, receipt.diff]) if (artifact && !artifact.key.startsWith(`${body.objectPrefix}/`)) throw new Error("invalid_artifact");
            } else {
              const execution = state.prepare("SELECT verification_digest FROM operations WHERE id = ? AND action = 'execute'").get(body.executionOperationId) as { verification_digest: string | null } | undefined;
              const cancellation = execution?.verification_digest ? await options!.runtime!.cancel(body) : { state: "not_started" as const };
              if (cancellation.state !== "not_started" && cancellation.state !== "started") throw new Error("command_runtime_state_unresolved");
              const retained = state.prepare("SELECT result FROM operations WHERE id = ? AND action = 'execute'").get(body.executionOperationId) as { result: string | null } | undefined;
              const hasReceipt = Boolean(retained?.result && commandExecutionResponseSchema.parse(JSON.parse(retained.result)).version === "command-result-v1");
              if (cancellation.state === "not_started" && !hasReceipt) recordNotStarted(body.executionOperationId, "cancelled");
              result = { accepted: true, started: hasReceipt || cancellation.state === "started" };
            }
            state.prepare("UPDATE operations SET result = ? WHERE id = ? AND result IS NULL").run(JSON.stringify(result), body.requestOperationId);
            return JSON.parse((state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string }).result) as unknown;
          })();
          active.set(body.requestOperationId, work);
          void work.finally(() => active.delete(body.requestOperationId)).catch(() => {});
        }
        try { return await active.get(body.requestOperationId); }
        catch {
          const terminal = state.prepare("SELECT result FROM operations WHERE id = ?").get(body.requestOperationId) as { result: string | null };
          if (terminal.result) return JSON.parse(terminal.result) as unknown;
          return reply.code(503).send({ error: { code: "command_operation_unavailable" } });
        }
      });
    }
  });
}
