import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import type {
  createDatabase,
  repositoryAccessSources,
} from "@concord/database";
import {
  createGitForgeProvider,
  decryptRepositoryCredential,
  parseGitForgeType,
  type GitForgeCoreProvider,
  type GitForgeProviderType,
  type GitForgeRepository,
} from "@concord/git";

type Executor = Pick<ReturnType<typeof createDatabase>["db"], "execute">;
type Source = typeof repositoryAccessSources.$inferSelect;
type Verification = {
  encryptionKey: string;
  provider: (
    type: GitForgeProviderType,
    baseUrl: string,
    token: string,
  ) => GitForgeCoreProvider;
  checked?: (workspaceId: string, userId: string, readUrl?: string) => void;
};
const verification = new AsyncLocalStorage<Verification>();
export function withRepositoryVerification<T>(
  options: Verification,
  run: () => T,
) {
  return verification.run(options, run);
}

function validClone(base: string, url: string) {
  if (!URL.canParse(url)) return false;
  const clone = new URL(url);
  return (
    clone.origin === new URL(base).origin &&
    !clone.username &&
    !clone.password &&
    !clone.search &&
    !clone.hash
  );
}

async function verifiedRepositories(
  db: Executor,
  userId: string | undefined,
  workspaceId: string,
  options: {
    encryptionKey?: string;
    sources?: Source[];
    writeUrl?: string;
    installationRepositoryId?: number;
    listed?: {
      id: string;
      generation: number;
      repositories: GitForgeRepository[];
    };
  } = {},
) {
  const context = verification.getStore();
  const key =
    options.encryptionKey ??
    context?.encryptionKey ??
    process.env.REPOSITORY_ENCRYPTION_KEY;
  if (!key) return null;
  const provider = context?.provider ?? createGitForgeProvider;
  const {
    rows: [account],
  } = await db.execute<{
    id: string;
    generation: number;
    provider: string;
    baseUrl: string;
    serviceId: number;
    serviceToken: string;
    personalId: number | null;
    personalToken: string | null;
  }>(sql`
    select f.id, f.generation, f.provider, f.base_url as "baseUrl",
           f.account_id::float8 as "serviceId", f.api_token_encrypted as "serviceToken",
           p.account_id::float8 as "personalId", p.credential_encrypted as "personalToken"
    from git_forge_connections f left join personal_git_accounts p
      on p.workspace_id=f.workspace_id and p.provider=f.provider and p.base_url=f.base_url
      and p.user_id=${userId ?? null}
    where f.workspace_id=${workspaceId} and not f.managed
  `);
  if (!account) return null;
  const { baseUrl, personalId, personalToken } = account;
  const listed = options.listed;
  if (
    listed &&
    (account.id !== listed.id || account.generation !== listed.generation)
  )
    return null;
  const type = parseGitForgeType(account.provider);
  const serviceToken = decryptRepositoryCredential(
    account.serviceToken,
    key,
  ).token;
  const available =
    listed?.repositories ??
    (await provider(type, baseUrl, serviceToken).listRepositories());
  const shared = options.sources
    ? available.filter((repo) =>
        options.sources?.some((source) => source.url === repo.cloneUrl),
      )
    : available;
  const needsProof = (repo: GitForgeRepository) =>
    !repo.public || repo.cloneUrl === options.writeUrl;
  const personal = new Map<number, GitForgeRepository>();
  let personalProvider;
  if (
    userId &&
    personalId &&
    personalToken &&
    personalId !== account.serviceId &&
    shared.some(needsProof)
  ) {
    const token = decryptRepositoryCredential(personalToken, key).token;
    if (token === serviceToken) return null;
    const client = provider(type, baseUrl, token);
    if ((await client.testConnection()).id !== personalId) return null;
    if (options.writeUrl)
      personalProvider = createGitForgeProvider(type, baseUrl, token);
    for (const repo of await client.listRepositories())
      personal.set(repo.id, repo);
  }
  const current = await db.execute(sql`
    select 1 from git_forge_connections f
    where f.id=${account.id} and f.generation=${account.generation}
      and f.api_token_encrypted=${account.serviceToken}
      and (${!personal.size} or exists(
        select 1 from personal_git_accounts p where p.workspace_id=f.workspace_id
          and p.user_id=${userId ?? null} and p.provider=f.provider and p.base_url=f.base_url
          and p.credential_encrypted=${personalToken}
      ))
  `);
  if (!current.rows.length) return null;
  const repositories = shared.filter((repo) => {
    if (!validClone(baseUrl, repo.cloneUrl)) return false;
    if (!needsProof(repo)) return true;
    const individual = personal.get(repo.id);
    if (
      !individual ||
      individual.cloneUrl !== repo.cloneUrl ||
      individual.fullName !== repo.fullName
    )
      return false;
    if (repo.cloneUrl !== options.writeUrl)
      return individual.permissions.pull || individual.permissions.push;
    return (
      individual.permissions.push &&
      (options.installationRepositoryId === undefined
        ? repo.permissions.push
        : type === "github" && repo.id === options.installationRepositoryId)
    );
  });
  function visibility(source: Source) {
    if (
      source.provider !== type ||
      source.baseUrl !== baseUrl ||
      !validClone(baseUrl, source.url)
    )
      return null;
    return (
      shared.find(
        (repo) =>
          repo.id === source.externalRepositoryId &&
          repo.cloneUrl === source.url,
      )?.public ?? null
    );
  }
  return {
    baseUrl,
    provider: type,
    repositories,
    visibility,
    personalProvider,
  };
}

export async function contextVisibility(
  db: Executor,
  workspaceId: string,
  url: string,
) {
  const { rows: sources } = await db.execute<Source>(sql`
    select workspace_id as "workspaceId", url, provider, base_url as "baseUrl",
           external_repository_id::float8 as "externalRepositoryId"
    from repository_access_sources where workspace_id = ${workspaceId} and url = ${url}
  `);
  if (!sources.length) return false;
  if (sources.length !== 1) return null;
  const source = sources[0]!;
  try {
    const verified = await verifiedRepositories(db, undefined, workspaceId, {
      sources,
    });
    return verified?.visibility(source) ?? null;
  } catch {
    return null;
  }
}

export async function visibleRepositories(
  db: Executor,
  userId: string,
  workspaceId: string,
  listed: {
    id: string;
    generation: number;
    repositories: GitForgeRepository[];
  },
) {
  try {
    return (
      (await verifiedRepositories(db, userId, workspaceId, { listed }))
        ?.repositories ?? []
    );
  } catch {
    return [];
  }
}

export async function hasLegacySources(db: Executor, workspaceId: string) {
  const { rows } = await db.execute(
    sql`select 1 from legacy_repository_sources where workspace_id=${workspaceId} limit 1`,
  );
  return rows.length > 0;
}

export async function resolveRepositorySource(
  db: Executor,
  userId: string,
  workspaceId: string,
  url: string,
): Promise<Source | null> {
  if (await hasLegacySources(db, workspaceId)) return null;
  try {
    const result = await verifiedRepositories(db, userId, workspaceId);
    const repository = result?.repositories.find((r) => r.cloneUrl === url);
    if (!result || !repository) return null;
    return {
      workspaceId,
      url,
      provider: result.provider,
      baseUrl: result.baseUrl,
      externalRepositoryId: repository.id,
    };
  } catch {
    return null;
  }
}

async function checkRepositoryAccess(
  db: Executor,
  userId: string | undefined,
  workspaceId: string,
  options: {
    source?: Source;
    readUrl?: string;
    requireTracked?: boolean;
    writeUrl?: string;
    installationRepositoryId?: number;
    encryptionKey?: string;
  } = {},
) {
  if (options.source && (await hasLegacySources(db, workspaceId))) return false;
  const registered = options.source
    ? [options.source]
    : (
        await db.execute<Source>(sql`
    select workspace_id as "workspaceId", url, provider, base_url as "baseUrl",
           external_repository_id::float8 as "externalRepositoryId"
    from repository_access_sources where workspace_id = ${workspaceId}
  `)
      ).rows;
  const selected = options.readUrl
    ? registered.filter((source) => source.url === options.readUrl)
    : [];
  if (!selected.length && options.requireTracked) return false;
  const sources = selected.length ? selected : registered;
  if (!sources.length) return { personalProvider: undefined };
  try {
    const verified = await verifiedRepositories(db, userId, workspaceId, {
      ...options,
      sources,
    });
    if (
      !verified ||
      !sources.every(
        (source) =>
          source.workspaceId === workspaceId &&
          source.provider === verified.provider &&
          source.baseUrl === verified.baseUrl &&
          verified.repositories.some(
            (repo) =>
              repo.id === source.externalRepositoryId &&
              repo.cloneUrl === source.url,
          ),
      )
    )
      return false;
    if (!options.source && userId)
      verification
        .getStore()
        ?.checked?.(
          workspaceId,
          userId,
          selected.length ? options.readUrl : undefined,
        );
    const trackedWrite = sources.some(
      (source) => source.url === options.writeUrl,
    );
    if (trackedWrite && !verified.personalProvider) return false;
    return {
      personalProvider: trackedWrite ? verified.personalProvider : undefined,
    };
  } catch {
    return false;
  }
}

export async function verifyRepositoryAccess(
  ...args: Parameters<typeof checkRepositoryAccess>
) {
  return Boolean(await checkRepositoryAccess(...args));
}

export function repositoryWriteAccess(
  db: Executor,
  userId: string | undefined,
  workspaceId: string,
  options: {
    writeUrl: string;
    encryptionKey?: string;
    installationRepositoryId?: number;
    requireTracked?: boolean;
    readUrl?: string;
  },
) {
  return checkRepositoryAccess(db, userId, workspaceId, options);
}
