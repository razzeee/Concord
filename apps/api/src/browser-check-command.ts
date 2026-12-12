import {
  commandRequestSchema,
  commandLimits,
  draftPreviewAction,
  draftPreviewInstructions,
  isPreviewScreenshot,
  type BrowserPreviewConfig,
  type BrowserCheckProposal,
  type Capability,
} from "@concord/contracts";
import {
  analysisSessions,
  analysisSessionSources,
  analysisSessionAttempts,
  type createDatabase,
} from "@concord/database";
import { recordCommandRequest, reviewCommand } from "@concord/commands";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];
export async function queueBrowserCheck(
  tx: Transaction,
  {
    id,
    workspaceId,
    userId,
    storyArtifactId,
    capabilities,
    requestId,
    code,
    config,
    proposal,
  }: {
    id: string;
    workspaceId: string;
    userId: string;
    storyArtifactId: string;
    capabilities: Capability[];
    requestId: string;
    code: typeof analysisSessionSources.$inferInsert;
    config: BrowserPreviewConfig;
    proposal: BrowserCheckProposal;
  },
) {
  const now = new Date();
  const operationId = crypto.randomUUID();
  const screenshotOnly = isPreviewScreenshot(proposal);
  const instructions = draftPreviewInstructions(
    proposal.action,
    proposal.expected,
  );
  await tx.insert(analysisSessions).values({
    id,
    workspaceId: workspaceId,
    requestedByUserId: userId,
    operationId,
    origin: { kind: "artifact", artifactId: storyArtifactId },
    instruction: "Run the confirmed disposable preview check.",
    capabilities: Array.from(
      new Set<Capability>(["core", "product", ...capabilities]),
    ),
    status: "running",
    attemptCount: 1,
    executionProvenance: {
      agent: "browser-check",
      adapter: "specpi-browser-qa",
      provider: "local",
      model: "chromium",
    },
    startedAt: now,
  });
  const attemptId = crypto.randomUUID();
  await tx.insert(analysisSessionAttempts).values({
    id: attemptId,
    workspaceId: workspaceId,
    analysisSessionId: id,
    attemptNumber: 1,
    operationId,
    status: "running",
    startedAt: now,
  });
  await tx.insert(analysisSessionSources).values([
    { ...code, analysisSessionId: id },
    {
      analysisSessionId: id,
      workspaceId: workspaceId,
      kind: "context",
      availability: "unavailable",
      unavailableReason: "The browser check uses only the pinned application.",
    },
  ]);
  const command = await recordCommandRequest(
    tx,
    commandRequestSchema.parse({
      version: "command-request-v1",
      workspaceId: workspaceId,
      analysisSessionId: id,
      attemptId,
      commandRequestId: id,
      generation: 1,
      command: {
        executable: "node",
        arguments: [
          "/opt/concord/browser-qa/draft-preview-check.mjs",
          config.fixture,
          config.requireScreenshot || screenshotOnly ? "required" : "optional",
          JSON.stringify({
            id,
            revision: proposal.application.revision,
            width: proposal.width,
            height: proposal.height,
            expectedListState: instructions?.listState ?? null,
            ...(screenshotOnly
              ? { mode: "screenshot", steps: proposal.steps }
              : {}),
          }),
          instructions ? draftPreviewAction : proposal.action,
          instructions?.expected ?? proposal.expected,
          instructions?.name ?? "",
        ],
        workingDirectory: ".",
      },
      sources: [
        {
          kind: "code",
          availability: "available",
          connectionId: code.connectionId,
          sourceGeneration: code.sourceGeneration,
          revision: code.revision,
          snapshotId: code.applicationIndexRunId,
        },
        {
          kind: "context",
          availability: "unavailable",
          connectionId: null,
          sourceGeneration: null,
          revision: null,
          snapshotId: null,
        },
      ],
      network: "none",
      secrets: [],
      limits: commandLimits,
      resultContractVersion: "command-result-v1",
    }),
    `browser-check:${id}`,
  );
  await reviewCommand(tx, {
    workspaceId: workspaceId,
    analysisSessionId: id,
    commandId: id,
    reviewerUserId: userId,
    outcome: "approved",
    expectedDigest: command.digest,
    requestId: requestId,
  });
}
