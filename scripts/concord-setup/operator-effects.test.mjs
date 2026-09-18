import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLocalEffects } from './operator-effects.mjs';
import { createProviderExecutor, parseForgejoPassword } from './providers.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const image = 'localhost/concord-pilot/worker@sha256:' + 'a'.repeat(64);

function context() {
  return {
    installationId: id,
    sourceHash: 'b'.repeat(64),
    snapshotRoot: '/snapshot',
    deploymentDir: '/deployment',
    serviceUid: 1234,
    serviceGid: 1234,
    plan: { version: 'concord-install-plan-v1', deployment: { project: 'concord-pilot', docker: { endpoint: 'unix:///run/docker.sock' } }, qualification: { images: { worker: image } } },
    identities: { poolId: id, storeId: id, sourceStoreId: id },
    receipts: {},
  };
}

test('local router executes application requests in the non-root pilot tool and forwards only publications to root', async () => {
  const root = [], calls = [];
  const docker = {
    runServiceReceipt: async (service, args, input) => { calls.push({ service, args, input }); return { output: '{"migrated":true}\n', receipt: { service, exitCode: 0, containerId: 'c'.repeat(64) } }; },
  };
  const effects = createLocalEffects(context(), async (kind, data) => { root.push([kind, data]); return { kind, data }; }, { docker });
  const result = await effects('application', { action: 'migrate', database: { name: 'concord', oid: '1', system_identifier: '2' } });
  assert.deepEqual(result, { migrated: true });
  assert.deepEqual(calls[0], { service: 'pilot-tool', args: [], input: JSON.stringify({ action: 'migrate', database: { name: 'concord', oid: '1', system_identifier: '2' } }) });
  assert.equal(root.some(([kind]) => kind === 'application'), false);
});

test('local verification re-inspects instead of returning a completed receipt blindly', async () => {
  const calls = [];
  const docker = { verifyImages: async receipt => { calls.push(receipt); return { verified: true }; } };
  const effects = createLocalEffects(context(), async () => undefined, { docker });
  const result = await effects('verify-stage', { stage: 'images', receipt: { configHash: 'c'.repeat(64) } });
  assert.deepEqual(result, { verified: true });
  assert.equal(calls.length, 1);
});

test('verified local effects are replayed without resetting the root journal intent', async () => {
  const calls = [];
  const input = context();
  input.effects = {};
  const initial = createLocalEffects(input, async (kind, data) => {
    assert.equal(kind, 'effect');
    input.effects[data.key] = { phase: data.phase, receipt: data.receipt };
  }, { docker: { runServiceReceipt: async () => ({ output: '{"migrated":true}', receipt: { id: 'receipt' } }) } });
  await initial('application', { action: 'migrate' });
  const effects = createLocalEffects(input, async kind => calls.push(kind), {
    docker: { runServiceReceipt: async () => { throw Error('must_not_rerun'); } },
  });
  assert.deepEqual(await effects('application', { action: 'migrate' }), { migrated: true });
  assert.deepEqual(calls, []);
});

test('resuming runner-only readiness does not restore application writers', async () => {
  const calls = [];
  const effects = createLocalEffects(context(), async () => { throw Error('unexpected_root_mutation'); }, {
    docker: {
      verifyRunner: async () => { calls.push('runner'); return { ready: true }; },
      verifyReady: async () => { throw Error('unexpected_application_readiness'); },
    },
  });
  assert.deepEqual(await effects('verify-stage', { stage: 'ready', receipt: { scope: 'runner-only', ready: true } }), { ready: true });
  assert.deepEqual(calls, ['runner']);
  await assert.rejects(effects('verify-stage', { stage: 'ready', receipt: { ready: true } }), /operator_readiness_scope_invalid/);
});

test('Forgejo provider captures the real random password and raw scoped token once', async () => {
  const stored = new Map(), commands = [];
  const executor = createProviderExecutor(context(), {
    docker: {
      execService: async (_service, args) => {
        commands.push(args);
        return args.includes('--raw') ? 'scoped-token\n' : "New user 'concord-provider' created successfully with random password 'random-password'\n";
      },
      runTool: async () => '',
    },
    request: async (kind, data) => {
      if (kind === 'read-secret') {
        if (!stored.has(data.name)) throw Error('secret_missing');
        return stored.get(data.name);
      }
      stored.set(data.name, data.value);
      return { name: data.name };
    },
    application: async data => { assert.equal(data.action, 'forgejo-identity'); return { accountId: 42, username: 'concord-provider' }; },
  });
  await executor.forgejo();
  assert.equal(stored.get('forgejo_admin'), 'random-password');
  assert.equal(stored.get('forgejo_provider'), 'scoped-token');
  assert.ok(commands.every(args => !args.includes('random-password') && !args.includes('scoped-token')));
  assert.equal(parseForgejoPassword("random password 'value'") , 'value');
});

test('MinIO policy files stay in the temporary non-root tool workspace', async () => {
  const input = context();
  input.plan.qualification.images.mc = image;
  const stored = new Map();
  stored.set('minio_admin_user', 'admin');
  stored.set('minio_admin_password', 'password');
  const mounts = [];
  const executor = createProviderExecutor(input, {
    temporaryRoot: '/tmp',
    docker: {
      execService: async () => '',
      runTool: async (_image, args, _input, values) => {
        mounts.push(...values);
        return args.includes('admin') ? JSON.stringify({ accessKey: 'access', secretKey: 'secret' }) : '';
      },
    },
    request: async (kind, data) => {
      if (kind === 'read-secret') {
        if (!stored.has(data.name)) throw Error('secret_missing');
        return stored.get(data.name);
      }
      stored.set(data.name, data.value);
      return { name: data.name };
    },
    application: async () => ({}),
  });
  await executor.minio();
  assert.ok(mounts.some(mount => mount.destination === '/run/concord/minio-policy.json'));
  assert.ok(mounts.some(mount => mount.destination === '/run/concord/minio-results-policy.json'));
  assert.ok(mounts.every(mount => mount.source.startsWith('/tmp/concord-minio-')));
});

test('activation uses the runtime-finalized inventory digest without changing its serialization contract', async () => {
  const input = context(), artifacts = [];
  input.commandImage = image;
  input.activationId = id;
  input.receipts['stage:bootstrap'] = { receipt: { journalId: id, markerId: 'c'.repeat(64), inventory: {} } };
  input.receipts['stage:finalize_pool'] = { receipt: { pool: { inventoryDigest: 'd'.repeat(64) } } };
  input.receipts['stage:quiesce'] = { receipt: { assessment: { digest: 'e'.repeat(64) } } };
  const effects = createLocalEffects(input, async (kind, data) => { if (kind === 'artifact') artifacts.push(data); return {}; }, {
    docker: { runInteractiveReceipt: async () => ({ events: [{ event: 'result', result: { activated: true } }], receipt: { exitCode: 0 } }) },
  });
  await effects('runtime', { action: 'activate' });
  assert.equal(JSON.parse(artifacts.find(value => value.name === 'activation.json').content).inventoryDigest, 'd'.repeat(64));
});
