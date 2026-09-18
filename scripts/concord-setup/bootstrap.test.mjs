import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { bootstrapCommand, frame } from './bootstrap.mjs';
import { readFile,mkdtemp,copyFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesDigest, digest } from './plan.mjs';
const statusRequest = { operation: 'status', sequence: 0, plan_hash: 'b'.repeat(64) };

test('bootstrap executes only a hashed sealed copy, never a checkout interpreter module', () => {
  const invocation = bootstrapCommand('/tmp/nonexistent-helper', 'a'.repeat(64), 'b'.repeat(64), statusRequest);
  assert.equal(invocation.executable, '/usr/bin/sudo');
  assert.deepEqual(invocation.arguments.slice(0, 4), ['--', '/usr/bin/python3', '-I', '-S']);
  assert.ok(invocation.arguments[5].includes('F_SEAL_WRITE'));
  const result = spawnSync('/usr/bin/python3', invocation.arguments.slice(2), { encoding: 'utf8', input: '', env: { PATH: '/usr/bin:/bin', PYTHONPATH: '/tmp/hostile', LD_PRELOAD: '' } });
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, 'concord_bootstrap_refused\n');
  assert.throws(() => bootstrapCommand('/tmp/helper', 'not-a-hash'));
});

test('isolated bootstrap actually executes a verified native FD and rejects changed bytes', async () => {
  const directory=await mkdtemp(join(tmpdir(),'concord-bootstrap-code-'));
  const executable=join(directory,'helper');await copyFile('/usr/bin/true',executable);
  try {
  const hash = bytesDigest(await readFile('/usr/bin/true'));
  const invocation = bootstrapCommand(executable, hash, 'b'.repeat(64), statusRequest);
  const run = args => spawnSync('/usr/bin/python3', args.slice(2), { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', PYTHONPATH: '/tmp/not-imported' } });
  assert.equal(run(invocation.arguments).status, 0);
  const changed = [...invocation.arguments]; changed[changed.length - 3] = '0'.repeat(64);
  const refused = run(changed);
  assert.equal(refused.status, 3);
  assert.equal(refused.stderr, 'concord_bootstrap_refused\n');
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('the native entrypoint rejects mutation substituted into a reviewed status elevation', async () => {
  const build = spawnSync('cargo', ['build','--locked','--manifest-path',new URL('../../tools/concord-setup-host/Cargo.toml',import.meta.url).pathname], { encoding:'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const directory = await mkdtemp(join(tmpdir(),'concord-native-request-'));
  const executable = join(directory,'helper');
  await copyFile(new URL('../../tools/concord-setup-host/target/debug/concord-setup-host', import.meta.url), executable);
  try {
  const invocation = bootstrapCommand(executable, bytesDigest(await readFile(executable)), statusRequest.plan_hash, statusRequest);
  for (const request of [
    { ...statusRequest, operation: 'resume' },
    { ...statusRequest, operation: 'verify', level: 'acceptance' },
  ]) {
    assert.notEqual(digest(request), invocation.requestDigest);
    const result = spawnSync('/usr/bin/python3', invocation.arguments.slice(2), { input: frame(request), env: { PATH: '/usr/bin:/bin' } });
    assert.equal(result.status, 3);
    assert.equal(result.stderr.toString(), 'request_binding_invalid\n');
  }
  } finally { await rm(directory,{recursive:true,force:true}); }
});
