import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  applicationRepositorySnapshotResponseSchema,
  repositoryCredentialSchema,
  runnerDraftPreviewResponseSchema,
  runnerDraftPublicationResponseSchema,
  runnerImportRepositoryResponseSchema,
  runnerInspectRefsResponseSchema,
  runnerPublishBatchResponseSchema,
  runnerResolveResponseSchema,
  runnerSnapshotResponseSchema,
  runnerGuidanceResponseSchema,
  sharedDisplayNameSchema,
  type ApplicationRepositorySnapshotResponse,
  type RepositoryCredential,
  type RepositorySnapshotFile,
  type SnapshotAttachment,
  type RunnerDraftPublication,
  type RunnerImportRepositoryRequest,
  type RunnerImportRepositoryResponse,
  type RunnerInspectRefsRequest,
  type RunnerInspectRefsResponse,
  type RunnerPublishBatchRequest,
  type RunnerPublishBatchResponse,
} from "@werkli/contracts";

export function werkliCommitAuthor(displayName: string) {
  return {
    name: sharedDisplayNameSchema.parse(displayName),
    email: "werkli@werkli.invalid",
  };
}

import { createForgejoProvider, forgejoWebhookAdapter } from "./forgejo.js";
import { createGitHubProvider, gitHubWebhookAdapter } from "./github.js";
import { gitHubOperations } from "./github-operations.js";
import { createGitLabProvider, gitLabWebhookAdapter } from "./gitlab.js";
import { gitLabOperations } from "./gitlab-operations.js";
import { forgejoOperations } from "./forgejo-operations.js";
import { repositoryLocation, type GitForgeOperations } from "./operations.js";
export { publishedReview, pullMetadataChange } from "./operations.js";
export type {
  GitForgeOperations,
  ForgeCheck,
  ForgeReview,
} from "./operations.js";
import type {
  GitForgeProvider,
  GitForgeProviderType,
  GitForgeWebhookAdapter,
} from "./forge.js";

export * from "./forge.js";
export * from "./forgejo.js";
export * from "./github.js";
export * from "./import-security.js";
export * from "./gitlab.js";

export function isDraftReviewBranch(branch: string) {
  return (
    branch.startsWith("werkli/drafts/") || branch.startsWith("concord/drafts/")
  );
}

const gitForgeRegistry: Record<
  GitForgeProviderType,
  {
    createProvider: (
      baseUrl: string,
      token: string,
      fetchImplementation?: typeof fetch,
    ) => GitForgeProvider;
    webhookAdapter: GitForgeWebhookAdapter;
    operations: typeof forgejoOperations;
    issuePath: string;
    pullRequestPath: string;
  }
> = {
  github: {
    createProvider: createGitHubProvider,
    operations: gitHubOperations,
    issuePath: "issues",
    pullRequestPath: "pull",
    webhookAdapter: gitHubWebhookAdapter,
  },
  forgejo: {
    createProvider: createForgejoProvider,
    operations: forgejoOperations,
    issuePath: "issues",
    pullRequestPath: "pulls",
    webhookAdapter: forgejoWebhookAdapter,
  },
  gitlab: {
    createProvider: createGitLabProvider,
    operations: gitLabOperations,
    issuePath: "-/issues",
    pullRequestPath: "-/merge_requests",
    webhookAdapter: gitLabWebhookAdapter,
  },
};

export function createGitForgeOperations(
  type: GitForgeProviderType,
  base: string,
  repository: string,
  token: string,
  fetchImplementation?: typeof fetch,
): GitForgeOperations {
  return gitForgeRegistry[type].operations(
    base,
    repository,
    token,
    fetchImplementation,
  );
}
export function gitForgeIssueUrl(
  type: GitForgeProviderType,
  base: string,
  repository: string,
  number: number,
) {
  return `${repositoryLocation(base, repository).web}/${gitForgeRegistry[type].issuePath}/${number}`;
}
export function gitForgePullRequestUrl(
  type: GitForgeProviderType,
  base: string,
  repository: string,
  number: number,
) {
  return `${repositoryLocation(base, repository).web}/${gitForgeRegistry[type].pullRequestPath}/${number}`;
}
export function parseGitForgeType(value: string): GitForgeProviderType {
  if (Object.hasOwn(gitForgeRegistry, value))
    return value as GitForgeProviderType;
  throw new Error(`Unsupported git forge provider: ${value}`);
}

export function createGitForgeProvider(
  type: GitForgeProviderType,
  baseUrl: string,
  token: string,
  fetchImplementation?: typeof fetch,
): GitForgeProvider {
  return gitForgeRegistry[type].createProvider(
    baseUrl,
    token,
    fetchImplementation,
  );
}

export function getGitForgeWebhookAdapter(
  type: GitForgeProviderType,
): GitForgeWebhookAdapter {
  return gitForgeRegistry[type].webhookAdapter;
}

function encryptionKey(encoded: string) {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32)
    throw new Error(
      "REPOSITORY_ENCRYPTION_KEY must be a base64-encoded 32-byte key",
    );
  return key;
}

export function encryptRepositoryCredential(
  credential: RepositoryCredential,
  encodedKey: string,
) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    encryptionKey(encodedKey),
    nonce,
  );
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credential), "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptRepositoryCredential(
  value: string,
  encodedKey: string,
): RepositoryCredential {
  const [version, nonce, tag, ciphertext] = value.split(".");
  if (version !== "v1" || !nonce || !tag || !ciphertext)
    throw new Error("Stored repository credential is invalid");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(encodedKey),
    Buffer.from(nonce, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return repositoryCredentialSchema.parse(
    JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8"),
    ),
  );
}

export type RepositoryResolver = (input: {
  url: string;
  ref: string;
  credential?: RepositoryCredential;
}) => Promise<{ revision: string; sourceTimestamp: string }>;
export type RepositorySnapshotReader = (input: {
  firstParentCandidates?: string[];
  includeStoryDates?: boolean;
  attachmentPaths?: string[];
  guidanceRepositoryId?: string;
  url: string;
  revision: string;
  credential?: RepositoryCredential;
}) => Promise<{
  revision: string;
  firstParents?: string[] | undefined;
  files: RepositorySnapshotFile[];
  attachments?: SnapshotAttachment[] | undefined;
}>;
export type ApplicationRepositorySnapshotReader = (input: {
  url: string;
  revision: string;
  isolationKey: string;
  credential?: RepositoryCredential;
}) => Promise<ApplicationRepositorySnapshotResponse>;

export async function readOutgoingContextGuidance(
  repo: {
    id: string;
    url: string | null;
    ref: string | null;
    defaultBranch: string | null;
    credentialEncrypted: string | null;
  },
  resolver: RepositoryResolver | undefined,
  reader: RepositorySnapshotReader | undefined,
  encryptionKey: string,
) {
  if (!repo.url) return [];
  if (!reader || !resolver)
    throw new Error(
      "Repository guidance is required before replacing the context repository",
    );
  const source = {
    url: repo.url,
    ...(repo.credentialEncrypted
      ? {
          credential: decryptRepositoryCredential(
            repo.credentialEncrypted,
            encryptionKey,
          ),
        }
      : {}),
  };
  const { revision } = await resolver({
    ...source,
    ref: repo.ref || repo.defaultBranch || "main",
  });
  const snapshot = await reader({
    ...source,
    revision,
    guidanceRepositoryId: repo.id,
  });
  if (snapshot.revision !== revision) throw new Error("revision_mismatch");
  return snapshot.files;
}
export type RepositoryDraftPreviewer = (input: {
  path: string;
  baseContent: string | null;
  content: string;
}) => Promise<{ diff: string }>;
export type RepositoryDraftPublisher = (
  input: RunnerDraftPublication,
) => Promise<{
  branch: string;
  revision: string;
  path: string;
  content: string;
}>;

export class RepositoryPublicationError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

export function createRunnerRepositoryResolver(
  runnerUrl: string,
  token: string,
): RepositoryResolver {
  return async (input) => {
    const response = await fetch(new URL("/repositories/resolve", runnerUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("repository_unavailable");
    return runnerResolveResponseSchema.parse(await response.json());
  };
}

export function createRunnerRepositoryDraftPreviewer(
  runnerUrl: string,
  token: string,
): RepositoryDraftPreviewer {
  return async (input) => {
    const response = await fetch(
      new URL("/repositories/draft-preview", runnerUrl),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok) throw new Error("repository_preview_unavailable");
    return runnerDraftPreviewResponseSchema.parse(await response.json());
  };
}

export function createRunnerRepositoryDraftPublisher(
  runnerUrl: string,
  token: string,
): RepositoryDraftPublisher {
  return async (input) => {
    const response = await fetch(
      new URL("/repositories/publish-draft", runnerUrl),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      throw new RepositoryPublicationError(
        body?.error?.code ?? "repository_publication_unavailable",
      );
    }
    return runnerDraftPublicationResponseSchema.parse(await response.json());
  };
}

export function createRunnerRepositorySnapshotReader(
  runnerUrl: string,
  token: string,
): RepositorySnapshotReader {
  return async (input) => {
    const response = await fetch(new URL("/repositories/snapshot", runnerUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("repository_snapshot_unavailable");
    const schema = input.guidanceRepositoryId
      ? runnerGuidanceResponseSchema
      : runnerSnapshotResponseSchema;
    return schema.parse(await response.json());
  };
}

export class ApplicationSnapshotError extends Error {
  constructor(
    public readonly code:
      "snapshot_too_large" | "application_repository_snapshot_unavailable",
  ) {
    super(code);
  }
}

export function createRunnerApplicationSnapshotReader(
  runnerUrl: string,
  token: string,
): ApplicationRepositorySnapshotReader {
  return (input) =>
    postRunnerJson(
      runnerUrl,
      token,
      "/repositories/application-snapshot",
      input,
      (data) => applicationRepositorySnapshotResponseSchema.parse(data),
      (code) =>
        new ApplicationSnapshotError(
          code === "snapshot_too_large"
            ? code
            : "application_repository_snapshot_unavailable",
        ),
      "application_repository_snapshot_unavailable",
    );
}

export type RepositoryRefsInspector = (
  input: RunnerInspectRefsRequest,
) => Promise<RunnerInspectRefsResponse>;

export type RepositoryImporter = (
  input: RunnerImportRepositoryRequest,
) => Promise<RunnerImportRepositoryResponse>;

export type RepositoryBatchPublisher = (
  input: RunnerPublishBatchRequest,
) => Promise<RunnerPublishBatchResponse>;

export class RepositoryImportError extends Error {
  constructor(public code: string) {
    super(code);
    this.name = "RepositoryImportError";
  }
}

async function postRunnerJson<T>(
  runnerUrl: string,
  token: string,
  path: string,
  input: unknown,
  parse: (data: unknown) => T,
  onError: (code: string) => Error,
  fallbackCode: string,
): Promise<T> {
  const response = await fetch(new URL(path, runnerUrl), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    throw onError(body?.error?.code ?? fallbackCode);
  }
  return parse(await response.json());
}

export function createRunnerRepositoryRefsInspector(
  runnerUrl: string,
  token: string,
): RepositoryRefsInspector {
  return (input) =>
    postRunnerJson(
      runnerUrl,
      token,
      "/repositories/inspect-refs",
      input,
      (data) => runnerInspectRefsResponseSchema.parse(data),
      (code) => new RepositoryImportError(code),
      "repository_unavailable",
    );
}

export function createRunnerRepositoryImporter(
  runnerUrl: string,
  token: string,
): RepositoryImporter {
  return (input) =>
    postRunnerJson(
      runnerUrl,
      token,
      "/repositories/import",
      input,
      (data) => runnerImportRepositoryResponseSchema.parse(data),
      (code) => new RepositoryImportError(code),
      "repository_import_failed",
    );
}

export function createRunnerBatchPublisher(
  runnerUrl: string,
  token: string,
): RepositoryBatchPublisher {
  return (input) =>
    postRunnerJson(
      runnerUrl,
      token,
      "/repositories/publish-batch",
      input,
      (data) => runnerPublishBatchResponseSchema.parse(data),
      (code) => new RepositoryPublicationError(code),
      "repository_publication_unavailable",
    );
}
