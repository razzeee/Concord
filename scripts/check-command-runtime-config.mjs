#!/usr/bin/env node
import { lstat, realpath, statfs, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readCommandPoolInventory } from '../apps/runner/dist/command-pool.js';
import { imagePattern } from '../apps/runner/dist/command-docker.js';
import { readOnlyProbeSources } from '../apps/runner/dist/command-host-runtime.js';
import { checkRunnerHost } from './check-runner-host.mjs';

export async function checkCommandRuntimeConfig(env, dependencies = {}) {
  const tool = dependencies.tool ?? ((name) => {
    for (const directory of ['/usr/bin', '/usr/sbin', '/bin', '/sbin', '/usr/local/bin', '/usr/local/sbin']) {
      try { accessSync(`${directory}/${name}`, constants.X_OK); return `${directory}/${name}`; } catch { /* Fixed trusted locations only. */ }
    }
    throw new Error('tool_unavailable');
  });
  const run = dependencies.run ?? ((name, args) => execFileSync(tool(name), args, { env: { PATH: '/usr/bin:/bin:/usr/sbin', LANG: 'C', LC_ALL: 'C' }, cwd: '/', timeout: 10000, maxBuffer: 1048576, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  const fs = dependencies.fs ?? { lstat, realpath, statfs, readFile };
  for (const name of ['RUNNER_POOL_CONFIG', 'RUNNER_ROOTLESS_SOCKET', 'RUNNER_WORKSPACE_ROOT', 'RUNNER_SOURCE_ROOT', 'RUNNER_CHECKOUT_ROOT', 'RUNNER_COMMAND_IMAGE', 'RUNNER_ISOLATION_POOL_ID', 'RUNNER_SERVICE_UID', 'RUNNER_SERVICE_GID']) if (!env[name]) throw new Error('configuration_missing');
  const pool = await (dependencies.inventory ?? readCommandPoolInventory)(env.RUNNER_POOL_CONFIG);
  if (pool.poolId !== env.RUNNER_ISOLATION_POOL_ID || pool.socket !== env.RUNNER_ROOTLESS_SOCKET || pool.workspaceRoot !== env.RUNNER_WORKSPACE_ROOT || pool.sourceRoot !== env.RUNNER_SOURCE_ROOT || pool.sourceRoot !== `${env.RUNNER_CHECKOUT_ROOT}/command-sources` || String(pool.serviceUid) !== env.RUNNER_SERVICE_UID || String(pool.serviceGid) !== env.RUNNER_SERVICE_GID || !imagePattern.test(env.RUNNER_COMMAND_IMAGE)) throw new Error('configuration_mismatch');
  const account = run('getent', ['passwd', String(pool.serviceUid)]).split(':');
  if (account.length !== 7 || account[2] !== String(pool.serviceUid) || account[3] !== String(pool.serviceGid)) throw new Error('service_identity_invalid');
  const prerequisite = (dependencies.host ?? checkRunnerHost)({ user: account[0], workspaceRoot: pool.workspaceRoot });
  if (!prerequisite.ok) throw new Error('host_prerequisites_unverified');
  for (const [file, start] of [['/etc/subuid', pool.subordinateUidStart], ['/etc/subgid', pool.subordinateGidStart]]) {
    const assigned = (await fs.readFile(file, 'utf8')).split('\n').map((line) => line.split(':')).filter(([owner]) => owner === account[0] || owner === String(pool.serviceUid));
    if (assigned.length !== 1 || Number(assigned[0][1]) !== start || Number(assigned[0][2]) < 65536) throw new Error('subordinate_mapping_invalid');
  }
  const socket = await fs.lstat(pool.socket);
  if (!socket.isSocket() || socket.uid !== pool.serviceUid || socket.mode & 0o007) throw new Error('socket_untrusted');
  for (const path of [env.RUNNER_CHECKOUT_ROOT, pool.workspaceRoot, pool.sourceRoot]) if (await fs.realpath(path) !== path || !(await fs.lstat(path)).isDirectory()) throw new Error('path_invalid');
  const parent = await fs.lstat(pool.workspaceRoot);
  if (parent.uid !== 0 || parent.mode & 0o022) throw new Error('pool_parent_untrusted');
  for (const path of [env.RUNNER_CHECKOUT_ROOT, pool.sourceRoot]) { const stat = await fs.lstat(path); if (stat.uid !== pool.serviceUid || stat.mode & 0o077) throw new Error('private_storage_untrusted'); }
  if ((await fs.statfs(pool.workspaceRoot)).type !== 0x58465342) throw new Error('pool_not_xfs');
  const asUser = (args) => run('runuser', ['--user', account[0], '--', tool('env'), '-i', 'PATH=/usr/bin:/bin', 'LANG=C', `HOME=${account[5]}`, `XDG_RUNTIME_DIR=/run/user/${pool.serviceUid}`, ...args]);
  for (const [flag, path] of [['-r',env.RUNNER_POOL_CONFIG],['-w',env.RUNNER_CHECKOUT_ROOT],['-w',pool.sourceRoot],['-x',pool.workspaceRoot]]) asUser([tool('test'),flag,path]);
  const docker = (args) => asUser([tool('docker'), '--host', `unix://${pool.socket}`, ...args]);
  const info = JSON.parse(docker(['info', '--format', '{{json .}}']));
  if (info.ID !== pool.daemonId || !info.SecurityOptions?.includes('name=rootless') || info.CgroupDriver !== 'systemd' || info.CgroupVersion !== '2') throw new Error('daemon_identity_invalid');
  const images = JSON.parse(docker(['image', 'inspect', env.RUNNER_COMMAND_IMAGE]));
  if (images.length !== 1 || !/^sha256:[0-9a-f]{64}$/.test(images[0]?.Id) || images[0].Config?.Labels?.['concord.supervisor'] !== 'command-supervisor-v1' || Object.keys(images[0].Config?.Volumes ?? {}).length) throw new Error('image_unavailable');
  const mounts = JSON.parse(run('findmnt', ['--json', '--mountpoint', pool.workspaceRoot, '--output', 'UUID,FSTYPE,OPTIONS'])).filesystems;
  if (mounts?.length !== 1 || mounts[0].uuid !== pool.filesystemUuid || mounts[0].fstype !== 'xfs' || !String(mounts[0].options).split(',').some((v) => v === 'prjquota' || v === 'pquota')) throw new Error('filesystem_identity_invalid');
  const report = run('xfs_quota', ['-x', '-c', 'report -p -b -n -N', '--', pool.workspaceRoot]);
  const quotas = new Map([...report.matchAll(/^[ \t]*#?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+/gm)].map((match) => [Number(match[1]), Number(match[4]) * 1024]));
  for (const slot of pool.slots) {
    const stat = await fs.lstat(slot.path);
    if (!stat.isDirectory() || await fs.realpath(slot.path) !== slot.path || stat.uid !== slot.uid || stat.gid !== slot.gid || quotas.get(slot.projectId) !== 1073741824) throw new Error('slot_quota_invalid');
    const attributes = run('xfs_io', ['-r', '-c', 'stat', slot.path]);
    const project = /^fsxattr\.projid\s*=\s*(\d+)\s*$/m.exec(attributes);
    const flags = /^fsxattr\.xflags\s*=\s*(0x[0-9a-f]+)/im.exec(attributes);
    if (Number(project?.[1]) !== slot.projectId || !(Number(flags?.[1]) & 0x200)) throw new Error('slot_inheritance_invalid');
  }
  await (dependencies.readonly ?? readOnlyProbeSources)(pool.sourceRoot);
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await checkCommandRuntimeConfig(process.env);
    console.log('PASS read-only host, daemon, pinned image, per-slot quota and probe-fixture prerequisites. Actual enforcement remains mandatory.');
  } catch {
    console.error('FAIL rootless runtime prerequisites. Read-only inspection requires administrator access to the dedicated service and quota state. Provision the host, pinned image, enforced XFS pool and recursive read-only probe fixture described in docs/runner-host.md. No volumes were reset; no automatic sudo, host changes or fallback.');
    process.exitCode = 1;
  }
}
