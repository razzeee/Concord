import { configuredWorktreeRoot } from "./worktree-root.js";
import { initReporting, flushReporting } from "@werkli/reporting/node";
import { createApp } from "./app.js";
import { resolveWorktreeRoot } from "./interactive-workbench.js";
import { startWorkbenchAttachmentSweeper } from "./workbench-attachments.js";
import { prepareAgentsViewArchive } from "./agentsview-archive.js";
import { idSchema } from "@werkli/contracts";
import {
  readRunnerCapabilities,
  workbenchNotificationToken,
} from "@werkli/commands/protocol";
import { readGithubSignIn } from "./github-sign-in.js";
import { readOidcOptions, readOperatorLinks } from "./oidc.js";
import { createCommandArtifactStore } from "@werkli/commands/artifact-store";
import { createPenpotProvider } from "@werkli/penpot";
import {
  createGitForgeProvider,
  createRunnerRepositoryDraftPreviewer,
  createRunnerBatchPublisher,
  createRunnerRepositoryResolver,
  createRunnerRepositorySnapshotReader,
} from "@werkli/git";

await initReporting("api");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (process.env.AGENTSVIEW_WORKSPACE_ID) {
  if (process.env.AGENTSVIEW_AUTH_CONFIGURED !== "true")
    throw new Error("Set AGENTSVIEW_AUTH_TOKEN when enabling AgentsView");
  const workspaceId = idSchema.parse(process.env.AGENTSVIEW_WORKSPACE_ID);
  await prepareAgentsViewArchive(
    databaseUrl,
    configuredWorktreeRoot(),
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
  process.env.WERKLI_ALLOW_DETERMINISTIC_ADAPTER === "true";
const app = await createApp({
  databaseUrl,
  oidc: readOidcOptions(process.env),
  githubSignIn: readGithubSignIn(process.env),
  operatorLinks: readOperatorLinks(process.env),
  registrationMode: process.env.WERKLI_REGISTRATION_MODE,
  rateLimitProxies: process.env.WERKLI_RATE_LIMIT_PROXIES,
  creationPolicy: process.env.WERKLI_CREATION_POLICY,
  smtpUrl: process.env.WERKLI_SMTP_URL,
  smtpFrom: process.env.WERKLI_SMTP_FROM,
  runnerVerificationToken: process.env.RUNNER_VERIFICATION_TOKEN,
  workbenchNotificationToken: workbenchNotificationToken(
    repositoryEncryptionKey,
  ),
  commandArtifacts,
  browserRunnerReady: async () => {
    const capabilities = await readRunnerCapabilities(
      process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
      runnerToken,
      3000,
    );
    return capabilities?.execution === true;
  },
  webOrigin,
  federation: {
    enabled: process.env.WERKLI_FEDERATION === "self-hosted",
    trustedProxy: process.env.WERKLI_FEDERATION_PROXY,
  },
  publicApiUrl,
  provisioningEnabled: Boolean(process.env.PROVISIONING_FORGEJO_URL),
  allowDeterministicFallback,
  cookieSecure,
  repositoryEncryptionKey,
  repositorySnapshotReader,
  skillPublisher: createRunnerBatchPublisher(
    process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
    runnerToken,
  ),
  skillResolver: createRunnerRepositoryResolver(
    process.env.RUNNER_URL ?? "http://127.0.0.1:4102",
    runnerToken,
  ),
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
