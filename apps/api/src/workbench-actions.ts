import { IncomingMessage } from "node:http";
import type { previewPush } from "./workbench-handoff.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  type SessionUser,
  getSessionUser,
  sessionCookieName,
} from "@concord/auth";
import {
  codeReviewSourceQuerySchema,
  cancelAnalysisSessionRequestSchema,
  commitShaSchema,
  createAnalysisSessionRequestSchema,
  createContextDraftSchema,
  createScheduleInputSchema,
  idSchema,
  previewScheduleTimingInputSchema,
  requestCommandSecretSchema,
  updateContextDraftSchema,
  updateScheduleInputSchema,
  workbenchSearchQuerySchema,
} from "@concord/contracts";

abstract class WorkbenchRequest extends IncomingMessage {
  abstract get pushPin(): PushPin | undefined;
  abstract get actor(): SessionUser;
  abstract get requestId(): string | undefined;
}
type PushPin = Awaited<ReturnType<typeof previewPush>>["pin"];
export function workbenchPushPin(request: FastifyRequest) {
  return request.raw instanceof WorkbenchRequest
    ? request.raw.pushPin
    : undefined;
}
export const pushInput = z.strictObject({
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
const source = codeReviewSourceQuerySchema.strict();
const pr = source.extend({ number: z.int().positive() });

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
  return {
    definition: {
      name,
      requestIdentity,
      description,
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
    ) {
      const input: Record<string, unknown> = schema.parse(args);
      if (name === "push_workbench_pull_request") {
        if (!pushPin) throw new Error("Preview the push first.");
        delete input.applyDigest;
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
        ...(method !== "GET" && Object.keys(input).length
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
      return { ok: true as const, data };
    },
  };
}

const actions = [
  routeAction(
    "list_context_revisions",
    "Read indexed revision history for the context repository.",
    "GET",
    "repositories/context/revisions",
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
    source.extend({ include: z.int().positive().optional() }),
  ),
  routeAction(
    "get_pull_request_diff",
    "Read a repository pull request diff and changed files at the expected revision.",
    "GET",
    "pull-requests/:number/diff",
    pr.extend({ expectedHeadRevision: commitShaSchema.optional() }),
  ),
  routeAction(
    "push_workbench_pull_request",
    "Preview the changes and destination before pushing. When the user requests a push, repeat with the returned digest as applyDigest. The title and description apply only to new pull requests.",
    "POST",
    "workbench/threads/:threadId/push-pr",
    pushInput,
  ),
  routeAction(
    "search_workbench_threads",
    "Find earlier messages and questions by text, including entry links and speaker.",
    "GET",
    "workbench/search",
    workbenchSearchQuerySchema.strict(),
  ),
  routeAction(
    "list_schedules",
    "List workspace Schedules and show which ones need attention.",
    "GET",
    "schedules",
  ),
  routeAction(
    "get_schedule",
    "Read a Schedule and its Runs, optionally selecting a Run.",
    "GET",
    "schedules/:scheduleId",
    schedule.extend({
      runId: idSchema.optional(),
      limit: z.int().min(1).max(50).optional(),
      offset: z.int().nonnegative().optional(),
    }),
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
    schedule.extend({ requestId: idSchema.optional() }),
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
    "List saved Context drafts.",
    "GET",
    "drafts",
  ),
  routeAction(
    "get_context_draft",
    "Read a Context draft and its base revision.",
    "GET",
    "drafts/:draftId",
    draft,
  ),
  routeAction(
    "create_context_draft",
    "Save a Context draft without publishing. Reuse requestId on retries.",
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
    "Preview the Git changes for a saved Context draft without publishing.",
    "POST",
    "drafts/:draftId/preview",
    draft,
    true,
  ),
  routeAction(
    "list_analysis_sessions",
    "Find past analysis or Story validation sessions. Filter by artifactId.",
    "GET",
    "analysis-sessions",
    z.strictObject({ artifactId: z.string().min(1).max(255).optional() }),
  ),
  routeAction(
    "get_analysis_session",
    "Inspect analysis findings, source revisions, events and command receipts.",
    "GET",
    "analysis-sessions/:sessionId",
    session.extend({ artifactId: z.string().optional() }),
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
