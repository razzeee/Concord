import { configuredWorktreeRoot } from "./worktree-root.js";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  idSchema,
  reviewRecheckVerdictSchema,
  type ProviderUsageReport,
} from "@werkli/contracts";
import { GitForgeRequestError } from "@werkli/git";
import {
  createPiDurableDriver,
  type createConfiguredModels,
  type PiDurableTurn,
} from "@werkli/agents/pi-durable";
import { redactToolSecrets } from "@werkli/agents/interactive";
import type { reviewRunRequestSchema } from "./http-contracts.js";
import { z } from "zod";
import {
  piUsage,
  publishReviewTranscript,
  reviewArchiveDirectory,
} from "./agentsview-archive.js";

type Models = Awaited<ReturnType<typeof createConfiguredModels>>;

class ReviewResponseError extends Error {}

function transcriptPullRequestUrl(value?: string) {
  if (!value) return undefined;
  const url = URL.parse(value);
  return url && ["http:", "https:"].includes(url.protocol)
    ? url.origin + url.pathname
    : "Invalid pull request URL";
}

function reviewFailure(error: unknown) {
  if (error instanceof GitForgeRequestError)
    return `Git forge request failed (HTTP ${error.status})`;
  if (error instanceof z.ZodError)
    return error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.code}`)
      .join("; ");
  if (error instanceof ReviewResponseError) return error.message;
  if (error instanceof SyntaxError) return "Invalid JSON response";
  if (error instanceof Error) {
    if ("errorCode" in error && typeof error.errorCode === "string")
      return error.errorCode;
    if ("code" in error && typeof error.code === "string") return error.code;
  }
  return "Review execution or persistence failed";
}

export function reviewTranscript(
  input: {
    workspaceId: string;
    actorId: string;
    runId: string;
    reviewId: string;
    requestedTarget: Pick<
      z.infer<typeof reviewRunRequestSchema>,
      | "repositoryKind"
      | "connectionId"
      | "sourceGeneration"
      | "pullRequestNumber"
      | "expectedHeadRevision"
      | "expectedPullRequestUrl"
      | "recheckFindingId"
    >;
    provider: string;
    model: string;
  },
  getCredential?: () => string | null,
) {
  let path: string | undefined;
  let publish: (() => void) | undefined;
  let parentId: string | null = null;
  let pass = "Preparation";
  const usage = new Map<
    string,
    { pass: string; report: ProviderUsageReport }
  >();
  let receivedReply = false;
  function record(role: string, message: string, report?: ProviderUsageReport) {
    if (!path) return;
    const id = randomUUID();
    const credential = getCredential?.();
    const text = redactToolSecrets(
      credential ? message.replaceAll(credential, "[REDACTED]") : message,
    );
    const entry = {
      type: "message",
      id,
      parentId,
      timestamp: new Date().toISOString(),
      message: {
        role,
        provider: report?.provider ?? input.provider,
        model: report?.model ?? input.model,
        usage: report && piUsage(report),
        content: [{ type: "text", text }],
      },
    };
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { flush: true });
    parentId = id;
    publish?.();
  }
  function passStatus(final = false) {
    let available = false;
    for (const { pass: source, report } of usage.values()) {
      if (source === pass)
        available ||=
          report.inputTokens !== null ||
          report.outputTokens !== null ||
          report.cacheReadTokens !== null ||
          report.cacheWriteTokens !== null ||
          report.costUsd !== null;
      if (final)
        record(
          "assistant",
          `${source} usage (null = unavailable): ${JSON.stringify(report)}`,
          report,
        );
    }
    return `${pass}: ${receivedReply ? "response captured" : "assistant transcript unavailable"}; ${available ? "usage reported" : "usage unavailable"}`;
  }
  return {
    async track<T>(execute: () => Promise<T>) {
      if (input.workspaceId !== process.env.AGENTSVIEW_WORKSPACE_ID)
        return execute();
      const root = configuredWorktreeRoot();
      const directory = reviewArchiveDirectory(root, input.workspaceId);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      path = join(directory, `${idSchema.parse(input.runId)}.jsonl`);
      const name = input.reviewId === input.runId ? "Code review" : "Recheck";
      const header = {
        type: "session",
        version: 3,
        id: input.runId,
        timestamp: new Date().toISOString(),
        cwd: `/concord/${input.workspaceId}`,
        name: `${name} ${input.runId}`,
      };
      writeFileSync(path, `${JSON.stringify(header)}\n`, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      const requestedTarget = {
        ...input.requestedTarget,
        expectedPullRequestUrl: transcriptPullRequestUrl(
          input.requestedTarget.expectedPullRequestUrl,
        ),
      };
      record(
        "user",
        `${name}\n${JSON.stringify({ ...input, requestedTarget })}\nOutcome: incomplete until a terminal outcome is recorded. Interrupted runs may have missing transcript or usage.`,
      );
      let value: T;
      try {
        const publishSnapshot = () =>
          publishReviewTranscript(root, input.workspaceId, input.runId);
        publishSnapshot();
        publish = publishSnapshot;
        value = await execute();
      } catch (error) {
        const reason = reviewFailure(error);
        record(
          "assistant",
          `${passStatus(true)}\nOutcome: failed\n${reason.slice(0, 1000)}`,
        );
        throw error;
      }
      const publishFinal = publish;
      publish = undefined;
      try {
        record("assistant", `${passStatus(true)}\nOutcome: completed`);
        publishFinal?.();
      } catch {
        console.error(
          `Could not finalize the AgentsView transcript for committed review run ${input.runId}`,
        );
      }
      return value;
    },
    observedEvidence(
      identity: Record<string, string | number | null> & {
        pullRequestUrl?: string;
      },
    ) {
      record(
        "assistant",
        `Observed evidence: ${JSON.stringify({ ...identity, pullRequestUrl: transcriptPullRequestUrl(identity.pullRequestUrl) })}`,
      );
    },
    begin(name: string, instruction: string) {
      if (pass !== "Preparation") record("assistant", passStatus());
      pass = name;
      receivedReply = false;
      record("user", `${name}\n${instruction}`);
    },
    response(text: string) {
      receivedReply = true;
      record("assistant", `${pass}\n${text}`);
    },
    usage(report: ProviderUsageReport) {
      if (!path) return;
      const previous = usage.get(report.callId);
      if (previous && previous.report.revision >= report.revision) return;
      usage.set(report.callId, { pass: previous?.pass ?? pass, report });
      record(
        "assistant",
        `${pass} usage checkpoint (null = unavailable): ${JSON.stringify(report)}`,
      );
    },
  };
}

export function reviewPassRunner(input: {
  models: Models;
  transcript: ReturnType<typeof reviewTranscript>;
  workspaceId: string;
  provider: string;
  model: string;
}) {
  return async function runPass(name: string, instruction: string) {
    let turn: PiDurableTurn | undefined;
    const driver = createPiDurableDriver({
      models: input.models,
      journal: {
        async read() {
          return structuredClone(turn);
        },
        async initialize(value) {
          turn ??= structuredClone(value);
          return structuredClone(turn);
        },
        async replace(expected, value) {
          if (turn?.version !== expected) return false;
          turn = structuredClone(value);
          return true;
        },
      },
    });
    input.transcript.begin(name, instruction);
    await driver.prepare({
      workspaceId: input.workspaceId,
      sessionId: randomUUID(),
      operationId: randomUUID(),
      runtimeId: randomUUID(),
      directory: "/workspace",
      providerID: input.provider,
      modelID: input.model,
      agent: "code-review",
      instruction,
      inputHash: createHash("sha256").update(instruction).digest("hex"),
      permissions: [{ permission: "*", pattern: "*", action: "deny" }],
    });
    const result = await driver.advance();
    if (result.phase !== "completed" || !result.output?.text)
      throw new ReviewResponseError(
        `${name} did not complete: ${result.errorCode ?? result.phase}`,
      );
    input.transcript.response(result.output.text);
    return JSON.parse(
      result.output.text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, ""),
    ) as unknown;
  };
}

export function citedPassage(
  finding: { filePath: string; startLine: number; endLine: number },
  files: { path: string; content: string }[],
) {
  const content = files.find((file) => file.path === finding.filePath)?.content;
  if (!content || finding.startLine < 1 || finding.endLine < finding.startLine)
    return null;
  const lines = content.replace(/\r?\n$/, "").split(/\r?\n/);
  if (finding.endLine > lines.length) return null;
  return lines.slice(finding.startLine - 1, finding.endLine).join("\n");
}

const verdictSchema = z.object({
  id: z.string(),
  verdict: z.enum(["confirmed", "rejected", "insufficient_evidence"]),
  reason: z.string().trim().min(1).max(2000),
});
const recheckSchema = verdictSchema.extend({
  verdict: reviewRecheckVerdictSchema,
});

export function readAssessments<T extends { id: string }>(
  rows: T[],
  ids: string[],
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (
    rows.length !== ids.length ||
    byId.size !== ids.length ||
    ids.some((id) => !byId.has(id))
  )
    throw new ReviewResponseError(
      "Review response did not assess each supplied finding exactly once",
    );
  return ids.map((id) => byId.get(id)!);
}

export function verificationResults(output: unknown, ids: string[]) {
  return readAssessments(
    z.object({ assessments: z.array(verdictSchema) }).parse(output).assessments,
    ids,
  );
}

export function recheckResults(output: unknown, ids: string[]) {
  return readAssessments(
    z.object({ assessments: z.array(recheckSchema) }).parse(output).assessments,
    ids,
  );
}
