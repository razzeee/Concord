import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { redactToolSecrets } from "@werkli/agents/interactive";
import { recordAudit } from "@werkli/audit";
import { scheduleDisclosureSchema } from "@werkli/contracts";
import {
  type createDatabase,
  repositoryConnections,
  sessionEvents,
  webSearchSettings,
  workspaceSchedules,
} from "@werkli/database";
import { enabledReads, granted, remoteTool } from "./approved-reads.js";
import { ExtensionHttpError } from "./extension-http-error.js";
import { webFetch } from "./workbench-fetch.js";
import { searxngEndpoint, webSearch } from "./workbench-web-search.js";

type Db = ReturnType<typeof createDatabase>["db"];

async function searchVersion(db: Db, workspaceId: string) {
  if (!searxngEndpoint()) return undefined;
  const [row] = await db
    .select({ version: webSearchSettings.version })
    .from(webSearchSettings)
    .where(
      and(
        eq(webSearchSettings.workspaceId, workspaceId),
        eq(webSearchSettings.provider, "searxng"),
      ),
    );
  return row?.version;
}

export async function disclosureDigest(
  db: Db,
  schedule: typeof workspaceSchedules.$inferSelect,
  repo: string,
  generation: number,
  name: string,
  args: Record<string, unknown>,
  question: string,
) {
  const providerVersion =
    name === webSearch.name
      ? await searchVersion(db, schedule.workspaceId)
      : null;
  return createHash("sha256")
    .update(
      JSON.stringify([
        schedule.id,
        schedule.createdByUserId,
        schedule.agentProfileId,
        repo,
        generation,
        name,
        args,
        question,
        providerVersion,
      ]),
    )
    .digest("hex");
}

export async function scheduleDisclosures(
  db: Db,
  schedule: typeof workspaceSchedules.$inferSelect,
  actorId: string,
  request: FastifyRequest,
) {
  const { id, workspaceId } = schedule;
  const target = and(
    eq(workspaceSchedules.workspaceId, workspaceId),
    eq(workspaceSchedules.id, id),
  );

  const [repo] = await db
    .select()
    .from(repositoryConnections)
    .where(
      and(
        eq(repositoryConnections.workspaceId, workspaceId),
        eq(repositoryConnections.kind, "primary_application"),
        isNull(repositoryConnections.deletedAt),
      ),
    );
  const reads = await enabledReads(db, workspaceId);
  const available = [
    webFetch,
    ...((await searchVersion(db, workspaceId)) ? [webSearch] : []),
    ...reads
      .filter(
        (read) =>
          repo &&
          schedule.agentProfileId &&
          granted(
            read.connection,
            repo.id,
            repo.sourceGeneration,
            new Set([schedule.agentProfileId]),
          ),
      )
      .map((read) =>
        remoteTool(read, {
          applicationConnectionId: repo?.id ?? null,
          baseRevision: repo?.currentRevision ?? null,
        }),
      ),
  ];
  const settings = {
    version: schedule.disclosureVersion,
    approved: schedule.disclosures.map((entry) => entry.name),
    tools: available.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  };
  if (request.method === "GET") return settings;
  const input = scheduleDisclosureSchema.parse(request.body);
  const stale = new ExtensionHttpError(
    409,
    "disclosure_changed",
    "Review the current request before approving it.",
  );
  if (input.version !== settings.version) throw stale;
  let disclosures: typeof schedule.disclosures = [];
  if (input.action !== "clear") {
    const question = available
      .find((tool) => tool.name === input.name)
      ?.disclosure?.(input.args);
    if (
      !repo ||
      !question ||
      question.length > 4000 ||
      redactToolSecrets(question) !== question
    )
      throw new ExtensionHttpError(
        400,
        "invalid_disclosure",
        "Check the destination and request fields.",
      );
    const digest = await disclosureDigest(
      db,
      schedule,
      repo.id,
      repo.sourceGeneration,
      input.name,
      input.args,
      question,
    );
    if (input.action === "preview") return { ...settings, digest, question };
    if (input.digest !== digest) throw stale;
    disclosures = [
      ...schedule.disclosures.filter((entry) => entry.name !== input.name),
      { name: input.name, digest },
    ];
  }
  const version = settings.version + 1;
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(workspaceSchedules)
      .set({ disclosureVersion: version, disclosures })
      .where(
        and(target, eq(workspaceSchedules.disclosureVersion, input.version)),
      )
      .returning();
    if (!updated) throw stale;
    await tx.insert(sessionEvents).values({
      workspaceId,
      type: "workspace.schedule_disclosures_changed",
      payload: { scheduleId: id, version },
    });
    await recordAudit(tx, {
      workspaceId,
      actorId,
      action: `schedule.disclosure_${input.action}`,
      targetType: "schedule",
      targetId: id,
      requestId: request.id,
      outcome: "succeeded",
      metadata: {
        version,
        operation: input.action === "clear" ? null : input.name,
      },
    });
  });
  return {
    ...settings,
    version,
    approved: disclosures.map((entry) => entry.name),
  };
}
