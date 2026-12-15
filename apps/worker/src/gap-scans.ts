import { loadWorkspaceMembership, verifyRepositoryAccess } from "@concord/auth";
import { storyCoverage } from "@concord/context";
import { gapScanJobSchema, missingStoryAssessment } from "@concord/contracts";
import {
  contextIndexRuns,
  type createDatabase,
  gapEvidence,
  gapScans,
  gapSources,
  hasGapSources,
  gaps,
  indexedContextArtifacts,
  indexedContextLinks,
  indexedContextRelationships,
  repositoryConnections,
  users,
} from "@concord/database";
import { decideWorkspaceAction } from "@concord/policy";
import {
  and,
  arrayContained,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import {
  currentDocument,
  documentGaps,
  evidenceChange,
} from "./document-gaps.js";
import { compareDocuments } from "./gap-baseline.js";
import { deliveryGaps } from "./delivery-gaps.js";
import { designGaps } from "./design-gaps.js";
import { applicationGaps } from "./application-gaps.js";
import { suggestProductIdeas } from "./product-ideas.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function processGapScan(
  db: Database,
  input: unknown,
  encryptionKey?: string,
) {
  const { scanId } = gapScanJobSchema.parse(input);
  const id = eq(gapScans.id, scanId);
  const running = and(id, eq(gapScans.status, "running"));
  await db
    .update(gapScans)
    .set({ status: "running" })
    .where(and(id, eq(gapScans.status, "queued")));
  const cancelled = new Error("Scan cancelled");
  async function run(
    tx: Transaction,
    ideaResult?: typeof gapScans.$inferSelect.ideaResult,
  ) {
    const [scan] = await tx.select().from(gapScans).where(running);
    if (!scan) return;
    const fail = async (errorCode: string) => {
      await tx
        .update(gapScans)
        .set({ status: "failed", completedAt: new Date(), errorCode })
        .where(running);
    };
    const { workspaceId, runId } = scan;
    const access = await loadWorkspaceMembership(
      tx,
      scan.requestedByUserId,
      workspaceId,
      { forShare: true },
    );
    if (
      !access?.aiValidationEnabled ||
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "product.use",
        access.archived,
      ).outcome !== "allow" ||
      !scan.capabilities.every((cap) => access.capabilities.includes(cap))
    )
      return fail("access_denied");
    const [source] = await tx
      .select({
        revision: contextIndexRuns.revision,
        connectionId: contextIndexRuns.connectionId,
        url: repositoryConnections.url,
      })
      .from(contextIndexRuns)
      .innerJoin(
        repositoryConnections,
        eq(repositoryConnections.id, contextIndexRuns.connectionId),
      )
      .where(
        and(
          eq(contextIndexRuns.workspaceId, workspaceId),
          eq(contextIndexRuns.id, runId),
          eq(contextIndexRuns.status, "completed"),
          eq(contextIndexRuns.current, true),
          eq(repositoryConnections.workspaceId, workspaceId),
          eq(repositoryConnections.kind, "context"),
          isNull(repositoryConnections.deletedAt),
          eq(repositoryConnections.sourceGeneration, scan.sourceGeneration),
          eq(repositoryConnections.status, "current"),
          eq(repositoryConnections.currentRevision, contextIndexRuns.revision),
          isNull(repositoryConnections.pendingUrl),
        ),
      )
      .for("share");
    if (!source?.url) return fail("source_changed");
    const canRead = (readUrl: string) =>
      verifyRepositoryAccess(tx, scan.requestedByUserId, workspaceId, {
        readUrl,
        ...(encryptionKey && { encryptionKey }),
      });
    if (!(await canRead(source.url))) return fail("access_denied");
    if (
      scan.selection?.includeDelivery &&
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "delivery.use",
        access.archived,
      ).outcome !== "allow"
    )
      return fail("access_denied");
    let errorCode = null;
    let selection = scan.selection;
    if (scan.selection) {
      const current = await gapSources(
        tx,
        workspaceId,
        access.capabilities.includes("design"),
        canRead,
      );
      const pins = scan.selection;
      const permitted = pins.repositories.filter((repo) =>
        hasGapSources(current, { ...pins, repositories: [repo], designs: [] }),
      );
      selection = { ...pins, repositories: permitted };
      const repositories = permitted.length === pins.repositories.length;
      const designs = hasGapSources(current, {
        ...scan.selection,
        repositories: [],
      });
      if (!repositories || !designs)
        errorCode = repositories
          ? "design_unavailable"
          : designs
            ? "repository_unavailable"
            : "sources_unavailable";
    }

    const artifacts = await tx
      .select()
      .from(indexedContextArtifacts)
      .where(eq(indexedContextArtifacts.runId, runId))
      .orderBy(asc(indexedContextArtifacts.stableId));
    const readable = artifacts.filter(
      (a) =>
        a.authoritative &&
        a.capabilities.every((cap) => scan.capabilities.includes(cap)),
    );
    const stories = readable.filter((a) => a.type === "story");
    if (stories.length !== artifacts.filter((a) => a.type === "story").length)
      return fail("incomplete_coverage");
    const selected = scan.selection && new Set(scan.selection.documentIds);
    if (
      !errorCode &&
      scan.selection?.includeIdeas &&
      !scan.ideaResult &&
      selected
    ) {
      const [claimed] = await tx
        .update(gapScans)
        .set({ ideaResult: { ideas: null } })
        .where(running)
        .returning({ id: gapScans.id });
      if (!claimed) return;
      const subjects = readable.filter((a) => selected.has(a.id));
      return () => suggestProductIdeas(db, scan, subjects, encryptionKey);
    }
    const storyIds = new Set(stories.map((s) => s.id));
    const linked = new Set<string>();
    const connections = new Map<string, Set<string>>();
    for (const table of [indexedContextLinks, indexedContextRelationships]) {
      const edges = await tx
        .select({
          from: table.sourceArtifactId,
          to: table.resolvedTargetArtifactId,
        })
        .from(table)
        .where(eq(table.runId, runId));
      for (const { from, to } of edges) {
        if (!to) continue;
        for (const [left, right] of [
          [from, to],
          [to, from],
        ] as const) {
          const targets = connections.get(left) ?? new Set<string>();
          targets.add(right);
          connections.set(left, targets);
        }
        if (storyIds.has(from)) linked.add(to);
        if (storyIds.has(to)) linked.add(from);
      }
    }
    const plan = errorCode
      ? undefined
      : await compareDocuments(
          tx,
          scan,
          source,
          access,
          artifacts,
          readable,
          selected,
          connections,
        );
    const covered = storyCoverage(stories);
    const findings = documentGaps(
      readable,
      artifacts,
      connections,
      scan.capabilities,
      source.revision,
      selected,
      plan?.changed,
    );
    if (plan) findings.push(...plan.reused);
    if (scan.selection?.designs.length && scan.capabilities.includes("design"))
      findings.push(
        ...(await designGaps(
          tx,
          workspaceId,
          runId,
          source.connectionId,
          scan.selection,
          readable,
        )),
      );
    for (const requirement of readable) {
      if (
        requirement.type !== "requirement" ||
        (plan?.changed && !plan.changed.has(requirement.id)) ||
        (selected && !selected.has(requirement.id)) ||
        !currentDocument(requirement) ||
        linked.has(requirement.id)
      )
        continue;
      const body = requirement.markdown.trim();
      if (!body || covered({ ...requirement, stableId: requirement.stableId }))
        continue;
      findings.push({
        subject: requirement.stableId,
        discrepancy: "missing-story",
        artifactId: requirement.id,
        quote: body.slice(0, 1000),
        assessment: missingStoryAssessment,
        reason:
          "No published story links to this requirement or matches its title, ID or text.",
      });
    }
    if (selection?.repositories.length) {
      const code = await applicationGaps(
        tx,
        workspaceId,
        selection,
        readable,
        readable.length === artifacts.length,
      );
      findings.push(...code.findings);
      if (code.unavailable)
        errorCode =
          errorCode === "design_unavailable" ||
          errorCode === "sources_unavailable"
            ? "sources_unavailable"
            : "repository_unavailable";
      if (selection.includeDelivery) {
        const delivery = await deliveryGaps(
          tx,
          workspaceId,
          selection,
          readable,
          artifacts,
          connections,
        );
        if (delivery) findings.push(...delivery);
        else
          errorCode = errorCode
            ? "multiple_sources_unavailable"
            : "delivery_unavailable";
      }
    }
    const [actor] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.id, scan.requestedByUserId));
    for (const { subject, discrepancy, ...evidence } of findings.sort(
      (a, b) =>
        a.subject.localeCompare(b.subject) ||
        a.discrepancy.localeCompare(b.discrepancy),
    )) {
      const identity = { workspaceId, subject, discrepancy };
      await tx.insert(gaps).values(identity).onConflictDoNothing();
      const [gap] = await tx
        .select({ id: gaps.id, activity: gaps.activity })
        .from(gaps)
        .where(
          and(
            eq(gaps.workspaceId, workspaceId),
            eq(gaps.subject, identity.subject),
            eq(gaps.discrepancy, identity.discrepancy),
          ),
        )
        .for("update");
      const [previous] = await tx
        .select({
          quote: gapEvidence.quote,
          assessment: gapEvidence.assessment,
        })
        .from(gapEvidence)
        .innerJoin(gapScans, eq(gapScans.id, gapEvidence.scanId))
        .innerJoin(contextIndexRuns, eq(contextIndexRuns.id, gapScans.runId))
        .where(
          and(
            eq(gapEvidence.gapId, gap!.id),
            eq(contextIndexRuns.connectionId, source.connectionId),
            eq(gapScans.sourceGeneration, scan.sourceGeneration),
            arrayContained(gapScans.capabilities, scan.capabilities),
            inArray(gapScans.status, ["completed", "partial"]),
          ),
        )
        .orderBy(desc(gapScans.createdAt), desc(gapScans.id))
        .limit(1);
      const reason = previous && evidenceChange(subject, previous, evidence);
      if (reason)
        await tx
          .update(gaps)
          .set({
            status: "open",
            activity: [
              ...gap!.activity,
              {
                connectionId: source.connectionId,
                sourceGeneration: scan.sourceGeneration,
                capabilities: scan.capabilities,
                entry: {
                  actor: actor!,
                  at: new Date().toISOString(),
                  action: { type: "evidence_changed", reason },
                },
              },
            ],
          })
          .where(eq(gaps.id, gap!.id));
      await tx.insert(gapEvidence).values({
        gapId: gap!.id,
        scanId,
        ...evidence,
      });
    }
    const [finished] = await tx
      .update(gapScans)
      .set({
        status: errorCode ? "partial" : "completed",
        ...(plan &&
          scan.selection && {
            selection: {
              ...scan.selection,
              analysis: {
                scopeKey: plan.scopeKey,
                inputs: plan.inputs,
                comparison: plan.comparison,
                findingCount: findings.length,
              },
            },
          }),
        errorCode,
        ...(ideaResult && { ideaResult }),
        storyCount: stories.length,
        completedAt: new Date(),
      })
      .where(running)
      .returning({ id: gapScans.id });
    if (!finished) throw cancelled;
  }
  try {
    await db.transaction(async (tx) => {
      const [scan] = await tx
        .select({ selection: gapScans.selection })
        .from(gapScans)
        .where(
          and(
            running,
            sql`pg_try_advisory_xact_lock(hashtextextended(${scanId}, 0))`,
          ),
        );
      if (!scan) return;
      if (!scan.selection?.includeIdeas) {
        await run(tx);
        return;
      }
      const generate = await db.transaction(run);
      if (generate) await run(tx, { ideas: await generate() });
    });
  } catch (error) {
    if (error === cancelled) return;
    await db
      .update(gapScans)
      .set({
        status: "failed",
        completedAt: new Date(),
        errorCode: "scan_failed",
      })
      .where(running);
    throw error;
  }
}
