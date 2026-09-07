import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { checkCommandRuntimeConfig } from './check-command-runtime-config.mjs';

const pool = { poolId:'test-pool', serviceUid:1234,serviceGid:1234,subordinateUidStart:100000,subordinateGidStart:100000,socket:'/run/user/1234/docker.sock',workspaceRoot:'/srv/pool',sourceRoot:'/srv/runner/command-sources',filesystemUuid:'test-fs',daemonId:'daemon',slots:[{path:'/srv/pool/slot-01',projectId:10001,uid:100999,gid:100999}] };
const env={RUNNER_POOL_CONFIG:'/etc/concord/pool.json',RUNNER_ISOLATION_POOL_ID:pool.poolId,RUNNER_ROOTLESS_SOCKET:pool.socket,RUNNER_WORKSPACE_ROOT:pool.workspaceRoot,RUNNER_SOURCE_ROOT:pool.sourceRoot,RUNNER_CHECKOUT_ROOT:'/srv/runner',RUNNER_COMMAND_IMAGE:`test/image@sha256:${'a'.repeat(64)}`,RUNNER_SERVICE_UID:'1234',RUNNER_SERVICE_GID:'1234'};
function fixture(failure) {
  const calls=[];
  return {calls,dependencies:{tool:(name)=>`/usr/bin/${name}`,inventory:async()=>pool,host:()=>({ok:failure!=='host'}),readonly:async()=>{if(failure==='recursive')throw Error('missing fixture');},fs:{readFile:async()=>`runner:${failure==='mapping'?200000:100000}:65536\n`,realpath:async(path)=>path,statfs:async()=>({type:0x58465342}),lstat:async(path)=>({isSocket:()=>true,isDirectory:()=>true,uid:path===pool.workspaceRoot?0:path.includes('slot-01')?100999:1234,gid:100999,mode:path===pool.socket?0o660:0o700})},run:(name,args)=>{
    calls.push([name,args]);
    if(name==='getent')return 'runner:x:1234:1234::/home/runner:/bin/sh';
    if(name==='runuser'&&args.includes('/usr/bin/test')) {if(failure==='permissions')throw Error('denied');return '';}
    if(name==='runuser'&&args.includes('info'))return JSON.stringify({ID:failure==='daemon'?'wrong':'daemon',SecurityOptions:['name=rootless'],CgroupDriver:'systemd',CgroupVersion:'2'});
    if(name==='runuser')return JSON.stringify([{Id:`sha256:${'a'.repeat(64)}`,Config:{Labels:{'concord.supervisor':failure==='image'?'wrong':'command-supervisor-v1'}}}]);
    if(name==='findmnt')return JSON.stringify({filesystems:[{uuid:'test-fs',fstype:'xfs',options:'rw,prjquota'}]});
    if(name==='xfs_quota')return `#10001 0 0 ${failure==='quota'?0:1048576} 00 [--------]\n`;
    if(name==='xfs_io')return `fsxattr.projid = 10001\nfsxattr.xflags = ${failure==='inheritance'?'0x0':'0x200'}\n`;
    throw Error('unexpected effect');
  }}};
}
test('preflight checks daemon, image, hard project quotas and inheritance, not just socket/XFS presence',async()=>{
  for(const failure of ['host','daemon','image','quota','inheritance','recursive','mapping','permissions']) {const f=fixture(failure);await assert.rejects(checkCommandRuntimeConfig(env,f.dependencies));}
  const f=fixture();assert.deepEqual(await checkCommandRuntimeConfig(env,f.dependencies),{ok:true});
  assert.ok(f.calls.every(([,args])=>!args.some((arg)=>['create','start','exec','mount','limit','project -s'].includes(arg))));
});
test('acceptance checks prerequisites before installing its destructive cleanup trap',async()=>{
  const script=await readFile(new URL('./acceptance.sh',import.meta.url),'utf8');
  assert.ok(script.indexOf('node scripts/check-command-runtime-config.mjs')<script.indexOf('trap cleanup EXIT'));
  assert.ok(script.indexOf('node scripts/check-command-runtime-config.mjs')<script.indexOf('docker compose down'));
});
test('runner image carries the root tsconfig needed by the isolation driver',async()=>{
  const file=await readFile(new URL('../Dockerfile',import.meta.url),'utf8');
  assert.match(file,/COPY --from=build[^\n]*\/app\/tsconfig\.json/);
});

test('socket replacement runbook recreates only the runner with the original deployment configuration',async()=>{
  const doc=await readFile(new URL('../docs/runner-host.md',import.meta.url),'utf8');
  const commands=[...doc.matchAll(/```sh\n([\s\S]*?)```/g)].map(match=>match[1]).filter(command=>command.includes('--force-recreate runner'));
  assert.equal(commands.length,2);
  for(const command of commands){
    for(const required of ['--context "$APP_DOCKER_CONTEXT"','--env-file "$DEPLOY_ENV_FILE"','--project-name "$COMPOSE_PROJECT_NAME"','-f compose.yaml','-f compose.runner-rootless.yaml','--no-deps','--no-build','--pull never']) assert.ok(command.includes(required),required);
    assert.doesNotMatch(command,/\bdown\b|--volumes|--renew-anon-volumes/);
    assert.equal(spawnSync('bash',['-n'],{input:command}).status,0);
  }
  assert.ok(!commands[0].includes('compose.command-acceptance.yaml'));
  assert.ok(commands[1].includes('-f compose.command-acceptance.yaml'));
  const compose=await readFile(new URL('../compose.runner-rootless.yaml',import.meta.url),'utf8');
  assert.match(compose,/socket inode/);
  assert.match(doc,/not fully automatic/);
});
