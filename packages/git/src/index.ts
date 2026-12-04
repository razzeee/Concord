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
  type ApplicationRepositorySnapshotResponse,
  type RepositoryCredential,
  type RepositorySnapshotFile,
  type RunnerDraftPublication,
  type RunnerImportRepositoryRequest,
  type RunnerImportRepositoryResponse,
  type RunnerInspectRefsRequest,
  type RunnerInspectRefsResponse,
  type RunnerPublishBatchRequest,
  type RunnerPublishBatchResponse,
} from "@concord/contracts";

import { createForgejoProvider, forgejoWebhookAdapter } from "./forgejo.js";
import type {
  GitForgeProvider,
  GitForgeProviderType,
  GitForgeWebhookAdapter,
} from "./forge.js";

export * from "./forge.js";
export * from "./forgejo.js";
export * from "./import-security.js";

const gitForgeRegistry: Record<
  GitForgeProviderType,
  {
    createProvider: (
      baseUrl: string,
      token: string,
      fetchImplementation?: typeof fetch,
    ) => GitForgeProvider;
    webhookAdapter: GitForgeWebhookAdapter;
  }
> = {
  forgejo: {
    createProvider: createForgejoProvider,
    webhookAdapter: forgejoWebhookAdapter,
  },
};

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
  url: string;
  revision: string;
  credential?: RepositoryCredential;
}) => Promise<{ revision: string; files: RepositorySnapshotFile[] }>;
export type ApplicationRepositorySnapshotReader = (input: {
  url: string;
  revision: string;
  isolationKey: string;
  credential?: RepositoryCredential;
}) => Promise<ApplicationRepositorySnapshotResponse>;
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
    return runnerSnapshotResponseSchema.parse(await response.json());
  };
}

export function createRunnerApplicationSnapshotReader(
  runnerUrl: string,
  token: string,
): ApplicationRepositorySnapshotReader {
  return async (input) => {
    const response = await fetch(
      new URL("/repositories/application-snapshot", runnerUrl),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok)
      throw new Error("application_repository_snapshot_unavailable");
    return applicationRepositorySnapshotResponseSchema.parse(
      await response.json(),
    );
  };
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

export function createRunnerRepositoryRefsInspector(
  runnerUrl: string,
  token: string,
): RepositoryRefsInspector {
  return async (input) => {
    const response = await fetch(
      new URL("/repositories/inspect-refs", runnerUrl),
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
      throw new RepositoryImportError(
        body?.error?.code ?? "repository_unavailable",
      );
    }
    return runnerInspectRefsResponseSchema.parse(await response.json());
  };
}

export function createRunnerRepositoryImporter(
  runnerUrl: string,
  token: string,
): RepositoryImporter {
  return async (input) => {
    const response = await fetch(new URL("/repositories/import", runnerUrl), {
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
      throw new RepositoryImportError(
        body?.error?.code ?? "repository_import_failed",
      );
    }
    return runnerImportRepositoryResponseSchema.parse(await response.json());
  };
}

export function createRunnerBatchPublisher(
  runnerUrl: string,
  token: string,
): RepositoryBatchPublisher {
  return async (input) => {
    const response = await fetch(
      new URL("/repositories/publish-batch", runnerUrl),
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
    return runnerPublishBatchResponseSchema.parse(await response.json());
  };
}
