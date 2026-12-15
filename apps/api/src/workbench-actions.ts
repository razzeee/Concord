import {
  analysisHistoryQuery,
  analysisHistoryResponse,
  historyQuery,
} from "./http-contracts.js";
import { workbenchTextPage, readPage } from "./workbench-text.js";
import { resultSchema } from "./workbench-results.js";
import { IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import type { previewPush } from "./workbench-handoff.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  MAX_MCP_TOOL_OUTPUT_BYTES,
  redactToolSecrets,
} from "@concord/agents/interactive";
import {
  type SessionUser,
  getSessionUser,
  sessionCookieName,
} from "@concord/auth";
import {
  type Capability,
  contextDraftCollectionSchema,
  scheduleDetailQuerySchema,
  codeReviewSourceQuerySchema,
  cancelAnalysisSessionRequestSchema,
  commitShaSchema,
  createAnalysisSessionRequestSchema,
  createContextDraftSchema,
  createScheduleInputSchema,
  authoringContextInputSchema,
  storyNotesSchema,
  documentNotesSchema,
  suggestChangesSchema,
  gapScanRequestSchema,
  startGapScanSchema,
  idSchema,
  previewScheduleTimingInputSchema,
  requestCommandSecretSchema,
  requestPrivateValueSchema,
  updateContextDraftSchema,
  updateScheduleInputSchema,
  workbenchSearchQuerySchema,
  workbenchSearchPageSchema,
} from "@concord/contracts";
import type { ToolAuthority } from "@concord/database";

abstract class WorkbenchRequest extends IncomingMessage {
  abstract get gapScope():
    { capabilities: Capability[]; scanId?: string } | undefined;
  abstract get resultSchema(): Record<string, unknown> | undefined;
  abstract get toolAuthority(): ToolAuthority | undefined;
  abstract get threadId(): string;
  abstract get pushPin(): PushPin | undefined;
  abstract get actor(): SessionUser;
  abstract get requestId(): string | undefined;
}
export function workbenchGapScope(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.gapScope
    : undefined;
}
export function workbenchResultSchema(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.resultSchema
    : undefined;
}
export function workbenchAuthority(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest && request.raw.toolAuthority
    ? [request.raw.toolAuthority]
    : [];
}
type PushPin =
  Awaited<ReturnType<typeof previewPush>>["pin"] | { recover: true };
export function workbenchRequestThread(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.threadId
    : undefined;
}
export function workbenchPushPin(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.pushPin
    : undefined;
}
export const pushInput = z.strictObject({
  textOffset: z.int().nonnegative().optional(),
  previewDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  commitMessage: z.string().trim().min(1),
  prTitle: z.string().trim().min(1).max(255),
  prBody: z.string().trim().min(1).max(60000),
  applyDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export function workbenchRequestId(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.requestId
    : undefined;
}

export function workbenchActor(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.actor
    : undefined;
}

export async function requestUser(
  db: Parameters<typeof getSessionUser>[0],
  request: FastifyRequest,
) {
  return (
    workbenchActor(request) ??
    getSessionUser(db, request.cookies[sessionCookieName])
  );
}
const empty = z.strictObject({});
const schedule = z.strictObject({ scheduleId: idSchema });
const draft = z.strictObject({ draftId: idSchema });
const session = z.strictObject({ sessionId: idSchema });
export function pinnedDetailPage(
  data: unknown,
  offset: number,
  expectedDigest: unknown,
) {
  const resultDigest = createHash("sha256")
    .update(JSON.stringify(data))
    .digest("hex");
  if (offset && expectedDigest !== resultDigest)
    return {
      ok: false as const,
      code: -32602,
      message: "The result changed. Read it again from the first page.",
    };
  const page = workbenchDetailPage(data, offset);
  return {
    ok: true as const,
    data:
      page !== data && page && typeof page === "object"
        ? { ...page, resultDigest }
        : data,
  };
}
const historyPageSize = 10;
export function workbenchDetailPage<T>(data: T, offset = 0) {
  const text = JSON.stringify(data, null, 2);
  if (
    !offset &&
    Buffer.byteLength(redactToolSecrets(text)) <
      MAX_MCP_TOOL_OUTPUT_BYTES - 1024
  )
    return data;
  return workbenchTextPage(text, offset);
}

export function linkedSearchResults(
  data: unknown,
  workspaceUrl: URL,
  offset: number,
) {
  const page = workbenchSearchPageSchema.parse(data);
  const items = [];
  for (const item of page.items) {
    const url = new URL(`workbench/${item.thread.number}`, workspaceUrl);
    url.searchParams.set("message", item.linkId);
    const linked = { ...item, url: url.href };
    if (
      Buffer.byteLength(
        redactToolSecrets(
          JSON.stringify({ ...page, items: [...items, linked] }, null, 2),
        ),
      ) >
      MAX_MCP_TOOL_OUTPUT_BYTES - 128
    )
      break;
    items.push(linked);
  }
  const next = offset + items.length;
  return {
    ...page,
    items,
    ...(items.length && next < page.total ? { nextOffset: next } : {}),
  };
}
const source = codeReviewSourceQuerySchema.strict();
const pr = source.extend({ number: z.int().positive() });

function confirmDraft(args: Record<string, unknown>) {
  const input =
    "draftId" in args
      ? updateContextDraftSchema.extend(draft.shape).strict().parse(args)
      : createContextDraftSchema.parse(args);
  const artifact = "path" in input ? input.artifact : input;
  const target = "path" in input ? input.path : input.draftId;
  const gap =
    "gap" in input && input.gap ? ` This links it to gap ${input.gap.id}.` : "";
  const preview = artifact
    ? [
        artifact.title,
        artifact.markdown,
        ...artifact.relationships.map((edge) => `${edge.type}: ${edge.target}`),
      ].join("\n\n")
    : "";
  return `Save this unpublished Context draft?${gap}\n${target}\n\n${preview.length > 3000 ? preview.slice(0, 3000) + "… (partial preview)" : preview}`.trim();
}

function routeAction(
  name: string,
  description: string,
  method: "POST" | "PATCH" | "GET" | "DELETE",
  path: string,
  schema: z.ZodObject = empty,
  replaySafe = method === "GET",
) {
  const requestIdentity =
    name === "create_schedule" || name === "run_schedule_now";
  const paged = "resultDigest" in schema.shape;
  return {
    gap: path.startsWith("gap"),
    authoring: path.startsWith("changes/"),
    definition: {
      name,
      ...(name === "create_context_draft" || name === "update_context_draft"
        ? { draftConfirmation: confirmDraft }
        : {}),
      requestIdentity,
      description: paged
        ? `${description} Continue with resultDigest and nextTextOffset as textOffset.`
        : description,
      inputSchema: z.toJSONSchema(schema, { io: "input" }),
      replay:
        replaySafe || requestIdentity ? ("safe" as const) : ("unsafe" as const),
    },
    async run(
      app: FastifyInstance,
      workspaceId: string,
      threadId: string,
      actor: SessionUser,
      args: Record<string, unknown>,
      pushPin?: PushPin,
      authority?: ToolAuthority,
      gapCapabilities?: Capability[],
    ) {
      const input: Record<string, unknown> = schema.parse(args);
      const scanId =
        name === "list_gaps"
          ? idSchema.optional().parse(input.scanId)
          : undefined;
      if (scanId) delete input.scanId;
      const requestedResult = resultSchema.optional().parse(input.resultSchema);
      delete input.resultSchema;
      delete input.textOffset;
      if (paged) delete input.resultDigest;
      const history =
        name === "list_analysis_sessions"
          ? "sessions"
          : name === "list_context_drafts"
            ? "drafts"
            : null;
      if (history) input.limit = historyPageSize + 1;
      if (name === "push_workbench_pull_request") {
        if (!pushPin) throw new Error("Preview the push first.");
        delete input.applyDigest;
        delete input.previewDigest;
      }
      const requestId = requestIdentity
        ? idSchema.parse(input.requestId)
        : undefined;
      if (requestId) delete input.requestId;
      const route = path.replace(/:(\w+)/g, (_, key: string) => {
        if (key === "threadId") return idSchema.parse(threadId);
        const value = input[key];
        delete input[key];
        return key === "number"
          ? String(z.int().positive().parse(value))
          : idSchema.parse(value);
      });
      const query = new URLSearchParams();
      if (method === "GET") {
        for (const [key, value] of Object.entries(input))
          if (value !== undefined) query.set(key, String(value));
        if (route === "pull-requests") query.set("delivery", "true");
      }
      const response = await app.inject({
        method,
        url: `/api/workspaces/${idSchema.parse(workspaceId)}/${route}${query.size ? `?${query}` : ""}`,
        Request: class extends WorkbenchRequest {
          get gapScope() {
            return gapCapabilities
              ? { capabilities: gapCapabilities, ...(scanId ? { scanId } : {}) }
              : undefined;
          }
          get resultSchema() {
            return requestedResult;
          }
          get toolAuthority() {
            return authority;
          }
          get threadId() {
            return threadId;
          }
          get pushPin() {
            return pushPin;
          }
          get actor() {
            return actor;
          }
          get requestId() {
            return requestId;
          }
        },
        ...(method !== "GET" &&
        (Object.keys(input).length || name === "preview_gap_scan")
          ? { payload: input }
          : {}),
      });
      if (response.statusCode >= 500)
        return {
          ok: false as const,
          code: -32000,
          message: "Workspace action failed. Check its status before retrying.",
        };
      const data = response.body ? response.json<unknown>() : null;
      if (response.statusCode >= 400) {
        const error = z
          .object({ error: z.object({ message: z.string() }) })
          .safeParse(data);
        return {
          ok: false as const,
          code:
            response.statusCode === 403
              ? -32001
              : response.statusCode === 404
                ? -32004
                : -32602,
          message:
            error.data?.error.message ?? "Workspace action was rejected.",
        };
      }
      if (history) {
        const rows =
          history === "drafts"
            ? contextDraftCollectionSchema
                .parse(data)
                .drafts.map(({ id, number, status, artifact }) => ({
                  id,
                  number,
                  status,
                  title: artifact.title.slice(0, 120),
                  type: artifact.type,
                }))
            : analysisHistoryResponse
                .parse(data)
                .sessions.map(
                  ({ id, number, status, createdAt, instruction }) => ({
                    id,
                    number,
                    status,
                    createdAt,
                    instruction: instruction.slice(0, 120),
                  }),
                );
        const page = rows.slice(0, historyPageSize);
        return {
          ok: true as const,
          data: {
            [history]: page,
            ...(rows.length > historyPageSize
              ? { nextBeforeNumber: page.at(-1)!.number }
              : {}),
          },
        };
      }
      if (paged && !name.endsWith("_context_draft"))
        return pinnedDetailPage(
          data,
          Number(args.textOffset ?? 0),
          args.resultDigest,
        );
      return { ok: true as const, data };
    },
  };
}

const actions = [
  routeAction(
    "preview_gap_scan",
    "Preview published documents and sources for a gap scan. Narrow by focus or IDs. Pass the same scope and previewId to start_gap_scan.",
    "POST",
    "gap-scans/preview",
    gapScanRequestSchema.extend(readPage),
    true,
  ),
  routeAction(
    "start_gap_scan",
    "Queue the previewed gap scan. Findings are shared. No drafts are created.",
    "POST",
    "gap-scans",
    startGapScanSchema.required({ previewId: true }),
  ),
  routeAction(
    "get_gap_scan",
    "Check scan progress, scope, revision and requested product ideas.",
    "GET",
    "gap-scans/:scanId",
    z.strictObject({ scanId: idSchema, ...readPage }),
  ),
  routeAction(
    "list_gaps",
    "Read visible gaps, evidence and versions for proposed corrections. Pass scanId to limit results to one scan.",
    "GET",
    "gaps",
    z.strictObject({ scanId: idSchema.optional(), ...readPage }),
  ),
  routeAction(
    "get_authoring_context",
    "Find permitted references and related work at the current revision before preparing a proposal.",
    "POST",
    "changes/authoring-context",
    authoringContextInputSchema.extend(readPage),
    true,
  ),
  routeAction(
    "prepare_story_proposal",
    "Prepare an unsaved Story from notes. Show the proposal, questions and citations before requesting a save. Reuse requestId and assistance when saving.",
    "POST",
    "changes/draft-story",
    storyNotesSchema,
  ),
  routeAction(
    "prepare_document_proposal",
    "Prepare an unsaved document from notes. Show the proposal, questions and citations before requesting a save. Reuse requestId and assistance when saving.",
    "POST",
    "changes/draft-document",
    documentNotesSchema,
  ),
  routeAction(
    "suggest_document_changes",
    "Propose edits or refine a Story or document without saving. Show the edits and questions to the requester.",
    "POST",
    "changes/suggest",
    suggestChangesSchema,
  ),
  routeAction(
    "list_context_revisions",
    "Read indexed revision history for the context repository.",
    "GET",
    "repositories/context/revisions",
    z.strictObject(readPage),
  ),
  routeAction(
    "request_private_value",
    "Ask another reviewer for one private value for a pending analysis command. Explain its purpose. Never include a value or ask for one in chat. Workbench captures cannot use private values. Check the analysis session for the outcome.",
    "POST",
    "analysis-sessions/:sessionId/commands/:commandId/private-request",
    requestPrivateValueSchema.extend({
      sessionId: idSchema,
      commandId: idSchema,
    }),
  ),
  routeAction(
    "request_secret",
    "Ask a reviewer to grant a pending analysis command one use of a configured secret. Pass only the secret name. Workbench captures cannot use secrets.",
    "POST",
    "analysis-sessions/:sessionId/commands/:commandId/secret",
    requestCommandSecretSchema.extend({
      sessionId: idSchema,
      commandId: idSchema,
    }),
  ),
  routeAction(
    "list_pull_requests",
    "List recent pull requests with head revisions, CI and delivery status. Use include for an older request number.",
    "GET",
    "pull-requests",
    source.extend({ include: z.int().positive().optional(), ...readPage }),
  ),
  routeAction(
    "get_pull_request_diff",
    "Read a repository pull request diff and changed files at the expected revision.",
    "GET",
    "pull-requests/:number/diff",
    pr.extend({
      expectedHeadRevision: commitShaSchema,
      ...readPage,
    }),
  ),
  routeAction(
    "push_workbench_pull_request",
    "Preview the changes and destination. Continue with previewDigest and nextTextOffset as textOffset until you receive digest. When the user requests a push, repeat with digest as applyDigest. The title and description apply only to new pull requests.",
    "POST",
    "workbench/threads/:threadId/push-pr",
    pushInput,
  ),
  routeAction(
    "search_workbench_threads",
    "Find earlier messages and questions by text, including entry links and speaker. Pass nextOffset as offset for more matches.",
    "GET",
    "workbench/search",
    workbenchSearchQuerySchema.strict(),
  ),
  routeAction(
    "list_schedules",
    "List workspace Schedules and show which ones need attention.",
    "GET",
    "schedules",
    z.strictObject(readPage),
  ),
  routeAction(
    "get_schedule",
    "Read a Schedule and its Runs, optionally selecting a Run.",
    "GET",
    "schedules/:scheduleId",
    schedule.extend({ ...scheduleDetailQuerySchema.shape, ...readPage }),
  ),
  routeAction(
    "preview_schedule",
    "Check the bot profile, repository and next local run times before saving a Schedule.",
    "POST",
    "schedules/preview",
    previewScheduleTimingInputSchema,
    true,
  ),
  routeAction(
    "create_schedule",
    "Create a recurring or one-off Schedule with the selected profile and time zone. Reuse the same requestId when retrying.",
    "POST",
    "schedules",
    createScheduleInputSchema.extend({ requestId: idSchema.optional() }),
  ),
  routeAction(
    "update_schedule",
    "Edit a Schedule using the latest updatedAt as expectedUpdatedAt.",
    "PATCH",
    "schedules/:scheduleId",
    updateScheduleInputSchema
      .extend(schedule.shape)
      .required({ expectedUpdatedAt: true }),
  ),
  routeAction(
    "pause_schedule",
    "Pause future Runs of a Schedule.",
    "POST",
    "schedules/:scheduleId/pause",
    schedule,
  ),
  routeAction(
    "resume_schedule",
    "Resume a paused Schedule.",
    "POST",
    "schedules/:scheduleId/resume",
    schedule,
  ),
  routeAction(
    "run_schedule_now",
    "Trigger one manual Run of a Schedule. Reuse requestId on retries.",
    "POST",
    "schedules/:scheduleId/run-now",
    schedule.extend({
      requestId: idSchema.optional(),
      resultSchema: resultSchema.optional(),
    }),
  ),
  routeAction(
    "cancel_schedule_run",
    "Cancel a specific active Run.",
    "POST",
    "schedules/:scheduleId/runs/:runId/cancel",
    schedule.extend({ runId: idSchema }),
  ),
  routeAction(
    "delete_schedule",
    "Delete a Schedule when explicitly requested. Prefer pause for temporary changes.",
    "DELETE",
    "schedules/:scheduleId",
    schedule,
  ),
  routeAction(
    "list_context_drafts",
    "List saved Context drafts. For older drafts, pass nextBeforeNumber as beforeNumber.",
    "GET",
    "drafts",
    historyQuery.omit({ limit: true }).strict(),
  ),
  routeAction(
    "get_context_draft",
    "Read a Context draft and its base revision.",
    "GET",
    "drafts/:draftId",
    draft.extend(readPage),
  ),
  routeAction(
    "create_context_draft",
    "Save a Context draft for a Story, Feature, Requirement or other product document without publishing. Use a Story draft to track a bug or user outcome. Reuse requestId on retries.",
    "POST",
    "drafts",
    createContextDraftSchema.required({ requestId: true }),
  ),
  routeAction(
    "update_context_draft",
    "Save edited draft fields including acceptance criteria. Pass the last updatedAt to detect conflicts.",
    "PATCH",
    "drafts/:draftId",
    updateContextDraftSchema.extend(draft.shape).strict(),
  ),
  routeAction(
    "preview_context_draft",
    "Preview the Git diff for a saved Context draft.",
    "POST",
    "drafts/:draftId/preview",
    draft.extend(readPage),
    true,
  ),
  routeAction(
    "list_analysis_sessions",
    "Find past analysis or Story validation sessions. Filter by artifactId. For older sessions, pass nextBeforeNumber as beforeNumber.",
    "GET",
    "analysis-sessions",
    analysisHistoryQuery.omit({ limit: true }).strict(),
  ),
  routeAction(
    "get_analysis_session",
    "Inspect analysis findings, source revisions, events and command receipts.",
    "GET",
    "analysis-sessions/:sessionId",
    session.extend({ artifactId: z.string().optional(), ...readPage }),
  ),
  routeAction(
    "start_analysis_session",
    "Start analysis. For Story validation use an artifact origin and pin expectedContextRevision.",
    "POST",
    "analysis-sessions",
    createAnalysisSessionRequestSchema.refine(
      (input) =>
        input.origin.kind !== "artifact" || !!input.expectedContextRevision,
      "Pin the Context revision for artifact analysis.",
    ),
  ),
  routeAction(
    "cancel_analysis_session",
    "Cancel a running analysis session.",
    "POST",
    "analysis-sessions/:sessionId/cancel",
    cancelAnalysisSessionRequestSchema.extend(session.shape),
  ),
];

export const workbenchActions = new Map(
  actions.map((action) => [action.definition.name, action]),
);
