import { initReporting, flushReporting } from "@concord/reporting/node";
import { startWorker } from "./service.js";
import {
  createCommandRunnerClient,
  createHttpWorkbenchCommandNotifier,
} from "./commands.js";
import { workbenchNotificationToken } from "@concord/commands/protocol";
import {
  createDeterministicCommandAnalysisAdapter,
  piDurableAdapterName,
} from "@concord/agents";
import { createPenpotProvider } from "@concord/penpot";
import { createPenpotDocumentStorage } from "./penpot-storage.js";
import {
  createGitForgeProvider,
  createRunnerApplicationSnapshotReader,
  createRunnerBatchPublisher,
  createRunnerRepositoryDraftPublisher,
  createRunnerRepositoryImporter,
  createRunnerRepositoryRefsInspector,
  createRunnerRepositoryResolver,
  createRunnerRepositorySnapshotReader,
} from "@concord/git";

await initReporting("worker");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const runnerUrl = process.env.RUNNER_URL;
const runnerToken = process.env.RUNNER_TOKEN;
const repositoryEncryptionKey = process.env.REPOSITORY_ENCRYPTION_KEY;
if (!runnerUrl || !runnerToken || !repositoryEncryptionKey)
  throw new Error(
    "RUNNER_URL, RUNNER_TOKEN, and REPOSITORY_ENCRYPTION_KEY are required",
  );
const provisioningUrl = process.env.PROVISIONING_FORGEJO_URL;
const provisioningToken = process.env.PROVISIONING_FORGEJO_TOKEN;
if (Boolean(provisioningUrl) !== Boolean(provisioningToken))
  throw new Error(
    "PROVISIONING_FORGEJO_URL and PROVISIONING_FORGEJO_TOKEN must be configured together",
  );
const disabledDeterministicAdapter = {
  executionProvenance: {
    agent: "pi-durable",
    adapter: piDurableAdapterName,
    provider: "unconfigured",
    model: "unconfigured",
  },
  async *analyze() {
    yield {
      sequence: 1,
      type: "failure" as const,
      code: "agent_profile_required",
      message:
        "Configure and enable an agent profile in Agents & MCP (deterministic test adapter is disabled in production).",
      retryable: false,
    };
  },
};
const workbenchApiUrl =
  process.env.INTERNAL_API_URL ??
  process.env.PUBLIC_API_URL ??
  "http://127.0.0.1:4100";
const stopWorker = await startWorker(
  databaseUrl,
  Number(process.env.WORKER_PORT ?? 4101),
  {
    resolver: createRunnerRepositoryResolver(runnerUrl, runnerToken),
    snapshotReader: createRunnerRepositorySnapshotReader(
      runnerUrl,
      runnerToken,
    ),
    applicationSnapshotReader: createRunnerApplicationSnapshotReader(
      runnerUrl,
      runnerToken,
    ),
    draftPublisher: createRunnerRepositoryDraftPublisher(
      runnerUrl,
      runnerToken,
    ),
    repositoryImporter: createRunnerRepositoryImporter(runnerUrl, runnerToken),
    refsInspector: createRunnerRepositoryRefsInspector(runnerUrl, runnerToken),
    batchPublisher: createRunnerBatchPublisher(runnerUrl, runnerToken),
    gitForgeProviderFactory: createGitForgeProvider,
    encryptionKey: repositoryEncryptionKey,
    analysisAdapter:
      process.env.CONCORD_ALLOW_DETERMINISTIC_ADAPTER === "true"
        ? createDeterministicCommandAnalysisAdapter()
        : disabledDeterministicAdapter,
    commandRunner: createCommandRunnerClient(
      runnerUrl,
      runnerToken,
      process.env.RUNNER_SIGNING_KEY
        ? {
            keyId: process.env.RUNNER_SIGNING_KEY_ID ?? "v1",
            key: process.env.RUNNER_SIGNING_KEY,
          }
        : undefined,
    ),
    workbenchApiUrl,
    workbenchCommandNotifier: createHttpWorkbenchCommandNotifier(
      workbenchApiUrl,
      workbenchNotificationToken(repositoryEncryptionKey),
    ),
    penpot: {
      encryptionKey: repositoryEncryptionKey,
      providerFactory: createPenpotProvider,
      storage: await createPenpotDocumentStorage(),
    },
    ...(provisioningUrl && provisioningToken
      ? {
          provisioning: {
            baseUrl: provisioningUrl,
            token: provisioningToken,
            publicApiUrl: process.env.PUBLIC_API_URL ?? "http://api:4100",
          },
        }
      : {}),
    ...(process.env.RUNNER_VERIFICATION_TOKEN
      ? {
          schedules: {
            apiBaseUrl: process.env.PUBLIC_API_URL ?? "http://api:4100",
            internalToken: process.env.RUNNER_VERIFICATION_TOKEN,
          },
        }
      : {}),
  },
);

async function shutdown() {
  await stopWorker();
  await flushReporting();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
