import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoverHost } from './discover.mjs';
import { artifactDirectory } from './plan.mjs';

test('artifact discovery identifies the backing filesystem rather than the Btrfs subvolume', async () => {
  const uuid = '058c3fb3-73bb-4306-8ca1-7ac43a3077a1';
  const facts = await discoverHost({
    stat: async () => ({ uid: 1000, isDirectory: () => true }),
    realpath: async path => path,
    read: async () => '',
    run: (program, args) => {
      if (program === '/usr/bin/findmnt') {
        assert.deepEqual(args, ['--noheadings', '--output', 'UUID', '--target', artifactDirectory]);
        return uuid;
      }
      if (program === '/usr/bin/stat') return '8c3fb373bb4306';
      return '';
    },
  });
  assert.equal(facts.artifactDirectory?.filesystemId, uuid);
});

test('discovery never contacts an inactive daemon or runs provisioning/probes', async () => {
  const calls = [];
  const facts = await discoverHost({
    stat: async () => { throw Object.assign(Error(), { code: 'ENOENT' }); },
    read: async path => path === '/etc/os-release' ? 'ID=fedora\nVERSION_ID=qualified-test\n' : path === '/sys/fs/selinux/enforce' ? '1' : path === '/etc/subuid' || path === '/etc/subgid' ? '' : path === '/proc/net/unix' ? 'no listening docker socket' : '',
    run: (program, args) => {
      calls.push([program, args]);
      if (program === '/usr/bin/getent' || program === '/usr/bin/rpm') return '';
      if (program === '/usr/bin/docker' && args.join(' ') === 'context show') return 'default';
      if (program === '/usr/bin/docker' && args.join(' ') === 'context inspect default') return JSON.stringify([{ Endpoints: { docker: { Host: 'unix:///var/run/docker.sock' } } }]);
      throw Error('unexpected_command');
    },
  });
  assert.equal(facts.docker, null);
  assert.ok(facts.blockers.includes('docker_unverified'));
  assert.ok(calls.every(([program]) => ['/usr/bin/getent','/usr/bin/rpm','/usr/bin/docker'].includes(program)));
  assert.ok(calls.filter(([program]) => program === '/usr/bin/docker').every(([, args]) => args[0] === 'context'));
});
