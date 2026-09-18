import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const safeName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value);
const safePath = value => typeof value === 'string' && /^\/(?:[^/.][^/]*\/?)*$/.test(value);
const imageReference = value => typeof value === 'string' && /^[-a-z0-9./:_]+@sha256:[a-f0-9]{64}$/.test(value);

function checkContext(context) { if (!context || !uuid(context.installationId) || !safePath(context.deploymentDir)) throw Error('provider_context_invalid'); }
function secret(value) { if (typeof value !== 'string' || !value.length || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) throw Error('provider_secret_invalid'); return value; }
function jsonOutput(output) { try { return JSON.parse(output); } catch { throw Error('provider_output_invalid'); } }

export const providerOperations = Object.freeze({
  postgres: Object.freeze({ healthcheck: ['CMD', 'pg_isready', '-U', 'concord_install', '-d', 'concord'], role: { name: 'concord_app', login: true, superuser: false, createdb: false, createrole: false, replication: false } }),
  minio: Object.freeze({
    healthcheck: ['CMD', 'curl', '-f', 'http://127.0.0.1:9000/minio/health/live'],
    buckets: ['concord-snapshots', 'concord-command-results'],
    alias: { command: ['alias', 'import', 'concord-admin'] },
    accessKey: { command: ['admin', 'accesskey', 'create', 'concord-admin', '--name', 'concord-pilot', '--policy', '/run/concord/minio-policy.json', '--json'] },
    resultAccessKey: { command: ['admin', 'accesskey', 'create', 'concord-admin', '--name', 'concord-pilot-results', '--policy', '/run/concord/minio-results-policy.json', '--json'] },
  }),
  forgejo: Object.freeze({
    healthcheck: ['CMD', 'curl', '-f', 'http://127.0.0.1:3000/api/healthz'],
    createUser: ['admin', 'user', 'create', '--username', 'concord-provider', '--email', 'concord-provider@concord.invalid', '--random-password', '--random-password-length', '64'],
    accessToken: ['admin', 'user', 'generate-access-token', '--username', 'concord-provider', '--token-name', 'concord-pilot', '--raw', '--scopes', 'read:user,write:repository'],
  }),
});

export function providerSecretReferences() {
  return { postgresAdmin: 'database-admin', database: 'database', minioAdminUser: 'minio_admin_user', minioAdminPassword: 'minio_admin_password', forgejoAdmin: 'forgejo_admin', forgejoProvider: 'forgejo_provider' };
}

export function providerPolicyFiles() {
  return {
    'minio-policy.json': JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::concord-snapshots/*'] }, { Effect: 'Allow', Action: ['s3:GetObject'], Resource: ['arn:aws:s3:::concord-command-results/*'] }] }),
    'minio-results-policy.json': JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::concord-command-results/*'] }] }),
  };
}

function parseAccessKey(value) {
  const output = typeof value === 'string' ? value.split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).find(Boolean) : value;
  if (!output || typeof output.accessKey !== 'string' || typeof output.secretKey !== 'string') throw Error('provider_access_key_output_invalid');
  return { accessKey: secret(output.accessKey), secretKey: secret(output.secretKey) };
}

export function createProviderExecutor(context, { docker, request, application, temporaryRoot = '/var/lib/concord/provider-tools' }) {
  checkContext(context);
  if (!docker || typeof docker.execService !== 'function' || typeof docker.runTool !== 'function' || typeof request !== 'function' || typeof application !== 'function') throw Error('provider_executor_invalid');
  const refs = providerSecretReferences();
  const read = async name => { const value = await request('read-secret', { name }); if(value?.present===false)throw Error('secret_missing'); return secret(typeof value === 'string' ? value : value?.value); };
  const optional = async name => { try { const value = await read(name); await write(name, value); return value; } catch (error) { if (error?.message === 'secret_missing') return undefined; throw error; } };
  const write = (name, value) => request('secret', { name, value: secret(value) });
  const priorEffect = key => Object.entries(context.effects ?? {}).find(([name]) => name.endsWith(`:${key}`) || name === key);
  const durable = async (key, work, receipt) => {
    if (priorEffect(key)) throw Error('provider_effect_outcome_ambiguous');
    await request('effect', { key, phase: 'intent', receipt: null });
    const value = await work();
    await request('effect', { key, phase: 'verified', receipt });
    return value;
  };
  const mcImage = () => {
    const image = context.plan.qualification?.images?.mc ?? context.plan.qualification?.images?.minioTool;
    if (!imageReference(image)) throw Error('provider_tooling_image_unqualified');
    return image;
  };
  const mcConfig = async () => JSON.stringify({ version: '10', aliases: { 'concord-admin': { url: 'http://minio:9000', accessKey: await read(refs.minioAdminUser), secretKey: await read(refs.minioAdminPassword), api: 'S3v4', path: 'auto' } } });
  const runMc = async (image, args, input, mounts) => {
    const command = ['--config-dir', '/run/concord/mc', ...args];
    if (!docker.runToolReceipt) return docker.runTool(image, command, input, mounts);
    const result = await docker.runToolReceipt(image, command, input, mounts);
    await request('effect', { key: `provider:tool:${result.receipt.id}`, phase: 'verified', receipt: result.receipt });
    await docker.removeOneShot(result.receipt.id);
    return result.output;
  };
  return {
    async postgres() {
      const result = await application({ action: 'database-role', database: context.database ?? context.identities?.database });
      if (!result || result.role !== 'concord_app' || result.superuser || result.createdb || result.createrole) throw Error('provider_database_role_unverified');
      return result;
    },
    async minio() {
      const image = mcImage();
      const config = await mcConfig();
      const temporary = await mkdtemp(join(temporaryRoot, 'concord-minio-'));
      const configPath = join(temporary, 'config.json');
      await writeFile(configPath, config, { mode: 0o600 });
      const configMount = { source: temporary, destination: '/run/concord/mc', readOnly: false };
      const policyMounts = await Promise.all(Object.entries(providerPolicyFiles()).map(async ([name, content]) => {
        const path = join(temporary, name);
        await writeFile(path, content, { mode: 0o600 });
        return { source: path, destination: `/run/concord/${name}`, readOnly: true };
      }));
      try {
        for (const bucket of providerOperations.minio.buckets) await runMc(image, ['mb', '--ignore-existing', `concord-admin/${bucket}`], undefined, [configMount]);
        const pair = async (name, key, command, mounts, accessKeyName) => {
          const existing = await optional(name);
          if (existing !== undefined) return parseAccessKey(existing);
          return durable(key, async () => {
            const value = parseAccessKey(await runMc(image, command, undefined, mounts));
            await write(name, JSON.stringify(value));
            return value;
          }, { provider: 'minio', accessKeyName });
        };
        const access = await pair('snapshot_credentials', 'provider:minio:snapshot-access', providerOperations.minio.accessKey.command, [configMount, ...policyMounts.slice(0, 1)], 'concord-pilot');
        const results = await pair('result_credentials', 'provider:minio:result-access', providerOperations.minio.resultAccessKey.command, [configMount, ...policyMounts.slice(1)], 'concord-pilot-results');
        await write('snapshot_access', access.accessKey); await write('snapshot_secret', access.secretKey); await write('result_access', results.accessKey); await write('result_secret', results.secretKey);
        return { buckets: providerOperations.minio.buckets, accessKey: { name: 'concord-pilot', secretRefs: ['snapshot_access', 'snapshot_secret'] }, resultAccessKey: { name: 'concord-pilot-results', secretRefs: ['result_access', 'result_secret'] } };
      } finally { await rm(temporary, { recursive: true, force: true }); }
    },
    async forgejo() {
      let admin = await optional(refs.forgejoAdmin);
      let token = await optional(refs.forgejoProvider);
      if (admin === undefined && token !== undefined) throw Error('provider_forgejo_outcome_ambiguous');
      if (admin === undefined) {
        let created;
        try { created = await durable('provider:forgejo:user', async () => { const output = await docker.execService('forgejo', providerOperations.forgejo.createUser); await write(refs.forgejoAdmin, parseForgejoPassword(output)); return output; }, { provider: 'forgejo', username: 'concord-provider' }); }
        catch { throw Error('provider_forgejo_creation_ambiguous'); }
        admin = parseForgejoPassword(created);
        await write(refs.forgejoAdmin, admin);
      }
      if (token === undefined) {
        let raw;
        try { raw = await durable('provider:forgejo:token', async () => { const output = await docker.execService('forgejo', providerOperations.forgejo.accessToken); await write(refs.forgejoProvider, parseRawSecret(output, 'provider_access_token')); return output; }, { provider: 'forgejo', username: 'concord-provider', scopes: ['read:user', 'write:repository'] }); }
        catch { throw Error('provider_forgejo_token_ambiguous'); }
        token = parseRawSecret(raw, 'provider_access_token');
        await write(refs.forgejoProvider, token);
      }
      const identity = await application({ action: 'forgejo-identity', providerToken: token });
      if (!Number.isSafeInteger(identity?.accountId) || identity.accountId < 1 || identity.username !== 'concord-provider') throw Error('provider_forgejo_identity_unverified');
      return { ...identity, tokenStored: true };
    },
  };
}

function parseRawSecret(value, reason) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.includes('\n') || result.includes('\r') || /[\x00-\x1f\x7f]/.test(result)) throw Error(`${reason}_invalid`);
  return secret(result);
}

export function parseForgejoPassword(output) {
  if (typeof output !== 'string') throw Error('provider_forgejo_password_invalid');
  const match = output.match(/random password\s+['"]?([^\s'"]+)['"]?/i) ?? output.match(/password\s*[:=]\s*['"]?([^\s'"]+)['"]?/i);
  if (!match) throw Error('provider_forgejo_password_invalid');
  return parseRawSecret(match[1], 'provider_forgejo_password');
}

export async function bootstrapProviders(context, executor) {
  checkContext(context);
  if (!executor || typeof executor.postgres !== 'function' || typeof executor.minio !== 'function' || typeof executor.forgejo !== 'function') throw Error('provider_executor_invalid');
  return { postgres: await executor.postgres(), minio: await executor.minio(), forgejo: await executor.forgejo() };
}

export async function provisionPostgres(context, executor) { return bootstrapProviders(context, executor).then(value => value.postgres); }
export async function provisionMinio(context, executor) { return bootstrapProviders(context, executor).then(value => value.minio); }
export async function provisionForgejo(context, executor) {
  if (typeof executor === 'function') {
    return executor('forgejo', { userCommand: providerOperations.forgejo.createUser, tokenCommand: providerOperations.forgejo.accessToken });
  }
  return bootstrapProviders(context, executor).then(value => value.forgejo);
}
