import type { PgBoss } from "pg-boss";

type QueueClient = Pick<PgBoss, "createQueue">;
export const gitForgeWebhookRetryLimit = 2;
export const workspaceProvisioningRetryLimit = 2;
export const contextIndexRetryDelaySeconds = 60;
export const repositorySynchronizationFailureQueue =
  "repository-synchronization-failed";
export const workspaceImportFailureQueue = "workspace-import-failed";

export async function createWorkerQueues(
  boss: QueueClient & Pick<PgBoss, "updateQueue">,
) {
  await boss.createQueue("workspace-created", {
    retryLimit: workspaceProvisioningRetryLimit,
  });
  await boss.createQueue(repositorySynchronizationFailureQueue);
  await boss.createQueue("repository-synchronize", {
    deadLetter: repositorySynchronizationFailureQueue,
  });
  await boss.updateQueue("repository-synchronize", {
    deadLetter: repositorySynchronizationFailureQueue,
  });
  await boss.createQueue("context-branch-check");
  await boss.createQueue("public-story-notification");
  await boss.createQueue("draft-branch-check");
  await boss.createQueue("context-draft-publish");
  await boss.createQueue("context-review-open", { retryLimit: 2 });
  await boss.createQueue("context-reindex", {
    retryLimit: 2,
    retryDelay: contextIndexRetryDelaySeconds,
    heartbeatSeconds: 30,
  });
  await boss.createQueue("application-reindex", {
    retryLimit: 2,
    retryDelay: contextIndexRetryDelaySeconds,
    heartbeatSeconds: 30,
  });
  await boss.createQueue("git-forge-webhook", {
    retryLimit: gitForgeWebhookRetryLimit,
  });
  await boss.createQueue("analysis-session");
  await boss.createQueue("gap-scan");
  await boss.createQueue("command-output-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  await boss.createQueue("analysis-dispatch-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  await boss.createQueue("workspace-event-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  await boss.createQueue("command-review-expire");
  await boss.createQueue("analysis-command-resume");
  await boss.createQueue("command-execute", {
    retryLimit: 1000,
    retryDelay: 10,
  });
  await boss.createQueue("command-cancel", {
    retryLimit: 1000,
    retryDelay: 10,
  });
  await boss.createQueue("command-source-reconcile", {
    retryLimit: 2,
    retryDelay: 10,
  });
  await boss.createQueue(workspaceImportFailureQueue);
  await boss.createQueue("workspace-import", {
    retryLimit: 1,
    expireInSeconds: 720,
    heartbeatSeconds: 30,
    deadLetter: workspaceImportFailureQueue,
  });
  await boss.updateQueue("workspace-import", {
    deadLetter: workspaceImportFailureQueue,
  });
  await boss.createQueue("import-credential-sweep", {
    retryLimit: 1,
    retryDelay: 10,
  });
  await boss.createQueue("schedule-sweep", { retryLimit: 2, retryDelay: 10 });
  await boss.createQueue("workbench-watch-sweep", {
    retryLimit: 2,
    retryDelay: 10,
  });
}

export async function createPenpotQueues(boss: QueueClient) {
  await boss.createQueue("penpot-document-cleanup", {
    retryLimit: 2,
    retryDelay: 10,
  });
  await boss.createQueue("penpot-synchronize", {
    retryLimit: 2,
    retryDelay: 10,
    retryBackoff: true,
  });
  await boss.createQueue("penpot-webhook", { retryLimit: 2, retryDelay: 10 });
  await boss.createQueue("penpot-poll", { retryLimit: 2, retryDelay: 10 });
}
