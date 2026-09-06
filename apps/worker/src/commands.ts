import { and, eq } from "drizzle-orm";
import { analysisSessions, commandExecutions, type createDatabase } from "@concord/database";
import { commandCancellationRequestSchema, commandCancellationResponseSchema, commandCapabilitiesSchema, commandExecutionResponseSchema, commandJobSchema, type CommandCancellationRequest, type CommandExecutionRequest, type CommandExecutionResponse } from "@concord/contracts";
import { prepareCommandExecution, finishCommandExecution, finishUnstartedCommandCancellation, finishUnstartedCommandExecution } from "@concord/commands/execution";
import { signCommandRequest, type CommandSigningKey } from "@concord/commands/protocol";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
export interface CommandRunnerClient {
  available(): Promise<boolean>;
  execute(body: CommandExecutionRequest): Promise<CommandExecutionResponse>;
  cancel(body: CommandCancellationRequest): Promise<{ started: boolean }>;
}

export function createCommandRunnerClient(url: string, token: string, key?: CommandSigningKey): CommandRunnerClient {
  async function send(route: string, input: CommandExecutionRequest | CommandCancellationRequest) {
    if (!key) throw new Error("command_signing_unavailable");
    const body = JSON.stringify(input);
    const response = await fetch(new URL(route, url), { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...signCommandRequest({ ...input, method: "POST", route, body }, key) }, body, signal: AbortSignal.timeout(360_000) });
    if (!response.ok || !response.body) throw new Error("command_runner_unavailable");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 96 * 1024 * 1024) throw new Error("command_result_too_large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  }
  return {
    available: async () => {
      if (!key) return false;
      try {
        const response = await fetch(new URL("/capabilities", url), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
        return response.ok && commandCapabilitiesSchema.parse(await response.json()).execution;
      } catch { return false; }
    },
    execute: async (body) => commandExecutionResponseSchema.parse(await send("/commands/executions", body)),
    cancel: async (body) => {
      const response = commandCancellationResponseSchema.parse(await send(`/commands/executions/${body.executionOperationId}/cancel`, body));
      return { started: response.started };
    },
  };
}

export async function processCommandExecution(db: Database, input: unknown, runner: CommandRunnerClient) {
  const job = commandJobSchema.parse(input);
  const [execution] = await db.select({ state: commandExecutions.state }).from(commandExecutions).where(and(eq(commandExecutions.operationId, job.operationId), eq(commandExecutions.workspaceId, job.workspaceId), eq(commandExecutions.analysisSessionId, job.analysisSessionId), eq(commandExecutions.attemptId, job.attemptId), eq(commandExecutions.commandId, job.commandId), eq(commandExecutions.policyDecisionId, job.policyDecisionId)));
  if (!execution || !["queued", "running"].includes(execution.state)) return;
  // Readiness gates new starts, not recovery of an already durable operation.
  // The runner can return a cached terminal receipt while its runtime is down.
  if (execution.state === "queued" && !await runner.available()) throw new Error("command_runtime_unavailable");
  const body = await prepareCommandExecution(db, job);
  if (!body) return;
  const result = await runner.execute(body);
  if (result.version === "command-not-started-v1") await finishUnstartedCommandExecution(db, job, result);
  else await finishCommandExecution(db, job, result);
}

export async function processCommandCancellation(db: Database, input: unknown, runner: CommandRunnerClient) {
  const job = commandJobSchema.parse(input);
  const [execution] = await db.select().from(commandExecutions).where(and(eq(commandExecutions.operationId, job.operationId), eq(commandExecutions.workspaceId, job.workspaceId), eq(commandExecutions.analysisSessionId, job.analysisSessionId), eq(commandExecutions.attemptId, job.attemptId), eq(commandExecutions.commandId, job.commandId), eq(commandExecutions.policyDecisionId, job.policyDecisionId)));
  if (!execution || execution.state !== "running" || !execution.cancellationOperationId) return;
  const [session] = await db.select().from(analysisSessions).where(eq(analysisSessions.id, execution.analysisSessionId));
  if (!session?.cancellationRequestedAt) return;
  const result = await runner.cancel(commandCancellationRequestSchema.parse({ version: "command-cancellation-v1", requestOperationId: execution.cancellationOperationId, executionOperationId: execution.operationId, policyDecisionId: execution.policyDecisionId, commandDigest: execution.commandDigest }));
  if (!result.started) await finishUnstartedCommandCancellation(db, job);
}
