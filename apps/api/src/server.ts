import { initReporting, flushReporting } from "@concord/reporting/node";
import { createApp } from "./app.js";
import { resolveWorktreeRoot } from "./interactive-workbench.js";
import { startWorkbenchAttachmentSweeper } from "./workbench-attachments.js";
import { prepareAgentsViewArchive } from "./agentsview-archive.js";
import {
  idSchema,
  browserPreviewConfigSchema,
  commandCapabilitiesSchema,
} from "@concord/contracts";
import { readOidcOptions } from "./oidc.js";
import { createCommandArtifactStore } from "@concord/commands/artifact-store";
import { createPenpotProvider } from "@concord/penpot";
import {
  createGitForgeProvider,
  createRunnerRepositoryDraftPreviewer,
  createRunnerRepositorySnapshotReader,
} from "@concord/git";

await initReporting("api");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (process.env.AGENTSVIEW_WORKSPACE_ID) {
  if (process.env.AGENTSVIEW_AUTH_CONFIGURED !== "true")
    throw new Error("Set AGENTSVIEW_AUTH_TOKEN when enabling AgentsView");
  const workspaceId = idSchema.parse(process.env.AGENTSVIEW_WORKSPACE_ID);
  await prepareAgentsViewArchive(
    databaseUrl,
    process.env.CONCORD_WORKTREE_ROOT || "/var/lib/concord-worktrees",
    workspaceId,
  );
}

const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const publicApiUrl = process.env.PUBLIC_API_URL ?? webOrigin;
const cookieSecure = process.env.COOKIE_SECURE !== "false";
const repositoryEncryptionKey = process.env.REPOSITORY_ENCRYPTION_KEY;
if (!repositoryEncryptionKey)
  throw new Error("REPOSITORY_ENCRYPTION_KEY is required");
const runnerToken = process.env.RUNNER_TOKEN;
if (!runnerToken) throw new Error("RUNNER_TOKEN is required");
const repositorySnapshotReader = createRunnerRepositorySnapshotReader(
  process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
  runnerToken,
);
const repositoryDraftPreviewer = createRunnerRepositoryDraftPreviewer(
  process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
  runnerToken,
);
const commandArtifacts = createCommandArtifactStore();
const allowDeterministicFallback =
  process.env.CONCORD_ALLOW_DETERMINISTIC_ADAPTER === "true";
const app = await createApp({
  databaseUrl,
  oidc: readOidcOptions(process.env),
  runnerVerificationToken: process.env.RUNNER_VERIFICATION_TOKEN,
  commandArtifacts,
  browserPreview: process.env.CONCORD_DRAFT_PREVIEW
    ? browserPreviewConfigSchema.parse(
        JSON.parse(process.env.CONCORD_DRAFT_PREVIEW),
      )
    : undefined,
  browserRunnerReady: async () => {
    const response = await fetch(
      new URL(
        "/capabilities",
        process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
      ),
      {
        headers: { authorization: `Bearer ${runnerToken}` },
        signal: AbortSignal.timeout(3000),
      },
    );
    return (
      response.ok &&
      commandCapabilitiesSchema.parse(await response.json()).execution
    );
  },
  webOrigin,
  publicApiUrl,
  provisioningEnabled: Boolean(process.env.PROVISIONING_FORGEJO_URL),
  allowDeterministicFallback,
  cookieSecure,
  repositoryEncryptionKey,
  repositorySnapshotReader,
  repositoryDraftPreviewer,
  gitForgeProviderFactory: createGitForgeProvider,
  penpotProviderFactory: createPenpotProvider,
});

const stopUploadSweeper = startWorkbenchAttachmentSweeper(
  resolveWorktreeRoot(),
  (err) => app.log.warn({ err }, "Workbench upload cleanup failed"),
);
app.addHook("onClose", stopUploadSweeper);
await app.listen({
  host: "0.0.0.0",
  port: Number(process.env.API_PORT ?? 4100),
});

async function shutdown() {
  await app.close();
  commandArtifacts?.close();
  await flushReporting();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
