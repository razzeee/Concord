import { startWorker } from "./service.js";
import { createForgejoProvider, createRunnerRepositoryDraftPublisher, createRunnerRepositoryResolver, createRunnerRepositorySnapshotReader } from "@concord/git";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const runnerUrl = process.env.RUNNER_URL;
const runnerToken = process.env.RUNNER_TOKEN;
const repositoryEncryptionKey = process.env.REPOSITORY_ENCRYPTION_KEY;
if (!runnerUrl || !runnerToken || !repositoryEncryptionKey) throw new Error("RUNNER_URL, RUNNER_TOKEN, and REPOSITORY_ENCRYPTION_KEY are required");
const stopWorker = await startWorker(databaseUrl, Number(process.env.WORKER_PORT ?? 4101), {
  resolver: createRunnerRepositoryResolver(runnerUrl, runnerToken),
  snapshotReader: createRunnerRepositorySnapshotReader(runnerUrl, runnerToken),
  draftPublisher: createRunnerRepositoryDraftPublisher(runnerUrl, runnerToken),
  forgejoProviderFactory: createForgejoProvider,
  encryptionKey: repositoryEncryptionKey,
});

async function shutdown() {
  await stopWorker();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
