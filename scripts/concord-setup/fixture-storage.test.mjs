import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {encryptUserRequest,decryptAdminResponse,manageFixtureStorage,signedStorageRequest} from './fixture-storage.mjs';
import {physicalObjectPrefix} from '../../tests/fixtures/concord-pilot.mjs';
import {digest} from './plan.mjs';

test('MinIO admin ciphertext authenticates complete blocks and rejects truncation or substitution',async()=>{
  for(const length of [0,1,16384,16385,32768]) {
    const bytes=randomBytes(length),password=randomBytes(32).toString('hex');
    const encoded=encryptUserRequest(password,bytes);
    assert.deepEqual(await decryptAdminResponse(password,encoded),bytes);
    await assert.rejects(decryptAdminResponse(password,encoded.subarray(0,-1)));
    const corrupt=Buffer.from(encoded);corrupt[corrupt.length-1]^=1;
    await assert.rejects(decryptAdminResponse(password,corrupt));
  }
});

test('real MinIO issues exact fixture permissions, resumes the same account, and revokes only that account',{skip:!process.env.CONCORD_MINIO_TEST_BINARY,timeout:60000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'concord-minio-'));
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
  const admin={accessKey:randomBytes(10).toString('hex'),secretKey:randomBytes(32).toString('hex')};
  const server=spawn(process.env.CONCORD_MINIO_TEST_BINARY,['server','--quiet','--address',`127.0.0.1:${port}`,root],{env:{PATH:'/usr/bin:/bin',HOME:root,MINIO_ROOT_USER:admin.accessKey,MINIO_ROOT_PASSWORD:admin.secretKey,MINIO_BROWSER:'off'},stdio:'ignore'});
  const stopped=once(server,'exit'),endpoint=`http://127.0.0.1:${port}`;
  try {
    let ready=false;
    for(let attempt=0;attempt<400;attempt++) {
      if(server.exitCode!==null)throw Error('minio_test_server_exited');
      try{if((await fetch(`${endpoint}/minio/health/live`)).ok){ready=true;break;}}catch{}
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.ok(ready,'private MinIO did not start');
    const invoke=(credentials,method,path,body)=>signedStorageRequest(endpoint,credentials,method,path,{},body);
    assert.equal((await invoke(admin,'PUT','/concord-command-results')).status,200);
    const fixtureId=randomUUID(),poolId=randomUUID(),operation=randomUUID(),installationId=randomUUID();
    const prefix=physicalObjectPrefix(operation),key=`/concord-command-results/${prefix}stdout`;
    const probe=`/concord-command-results/runtime-probes/${poolId}`;
    const foreign='/concord-command-results/workspaces/foreign/result';
    assert.equal((await invoke(admin,'PUT',foreign,Buffer.from('unrelated'))).status,200);
    const operations=[operation,...Array.from({length:63},()=>randomUUID())];
    const policy={Version:'2012-10-17',Statement:[{Sid:`cf${installationId.replaceAll('-','')}${fixtureId.replaceAll('-','')}`,Effect:'Allow',Action:['s3:GetObject','s3:PutObject'],Resource:[...operations.map(id=>`arn:aws:s3:::concord-command-results/${physicalObjectPrefix(id)}*`),`arn:aws:s3:::concord-command-results/runtime-probes/${poolId}`]}]};
    const input={version:'concord-fixture-storage-request-v1',endpoint,admin,fixtureId,poolId,installationId,policyName:`concord-fixture-${fixtureId}`,policy,policyDigest:digest(policy),credentials:{accessKey:`cf${fixtureId.replaceAll('-','').slice(0,18)}`,secretKey:randomBytes(30).toString('base64url')}};
    let lostCreate=false,creates=0;
    const interrupted={fetch:async(url,options)=>{
      const response=await fetch(url,options);
      if(url.includes('/add-user')){creates++;if(!lostCreate&&response.ok){lostCreate=true;if(response.body)await response.body.cancel();throw Error('create_response_lost');}}
      return response;
    }};
    await assert.rejects(manageFixtureStorage(input,'ensure',interrupted),/create_response_lost/);
    await assert.rejects(manageFixtureStorage({...input,credentials:{...input.credentials,secretKey:randomBytes(30).toString('base64url')}},'ensure'),/fixture_storage_credentials_changed/);
    const issued=await manageFixtureStorage(input,'ensure',interrupted);assert.equal(issued.phase,'issued');assert.equal(creates,1);
    assert.deepEqual(await manageFixtureStorage(input,'ensure'),issued);
    const sentinel={accessKey:randomBytes(10).toString('hex'),secretKey:randomBytes(30).toString('base64url')};
    assert.equal((await signedStorageRequest(endpoint,admin,'PUT','/minio/admin/v3/add-service-account',{},encryptUserRequest(admin.secretKey,Buffer.from(JSON.stringify({...sentinel,policy:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:GetObject'],Resource:['arn:aws:s3:::concord-command-results/*']}]}}))))).status,200);
    const foreignRevoke=await signedStorageRequest(endpoint,input.credentials,'DELETE','/minio/admin/v3/delete-service-account',{accessKey:sentinel.accessKey});
    assert.ok([403,404].includes(foreignRevoke.status),'fixture credential must not revoke another account');
    const escalate=await signedStorageRequest(endpoint,input.credentials,'POST','/minio/admin/v3/idp/builtin/policy/attach',{},encryptUserRequest(input.credentials.secretKey,Buffer.from(JSON.stringify({policies:['consoleAdmin'],user:input.credentials.accessKey}))));
    assert.equal(escalate.status,403,'fixture credential must not change its own policy');
    assert.equal((await invoke(sentinel,'GET',foreign)).bytes.toString(),'unrelated');
    assert.equal((await invoke(input.credentials,'PUT',key,Buffer.from('owned'))).status,200);
    assert.equal((await invoke(input.credentials,'GET',key)).bytes.toString(),'owned');
    for(const id of operations)assert.equal((await invoke(input.credentials,'PUT',`/concord-command-results/${physicalObjectPrefix(id)}stderr`,Buffer.from('fixture'))).status,200);
    assert.equal((await invoke(input.credentials,'PUT',probe,Buffer.from('concord-runtime-readiness-v1'))).status,200);
    for(const [method,path] of [['GET',foreign],['PUT',foreign],['DELETE',key],['GET','/concord-command-results'],['PUT',`${probe}-other`]])assert.equal((await invoke(input.credentials,method,path,method==='PUT'?Buffer.from('forbidden'):undefined)).status,403);
    assert.equal((await invoke(input.credentials,'PUT',`/concord-command-results/workspaces/${fixtureId}/sessions/${randomUUID()}/commands/foreign`,Buffer.from('forbidden'))).status,403);
    assert.equal((await invoke(input.credentials,'PUT',`/concord-command-results/workspaces/${operation}/sessions/${operation}/commands/${operation}/executions/${randomUUID()}/stdout`,Buffer.from('forbidden'))).status,403);
    await assert.rejects(manageFixtureStorage({...input,credentials:{...input.credentials,secretKey:randomBytes(30).toString('base64url')}},'ensure'),/fixture_storage_credentials_changed/);
    await assert.rejects(manageFixtureStorage({...input,installationId:randomUUID()},'revoke'),/fixture_storage_policy_changed/);
    await assert.rejects(manageFixtureStorage(input,'revoke',{fetch:async(url,options)=>{const response=await fetch(url,options);if(url.includes('/remove-user')&&response.status===200)throw Error('revoke_response_lost');return response;}}),/revoke_response_lost/);
    assert.equal((await manageFixtureStorage(input,'revoke')).phase,'revoked');
    assert.equal((await invoke(input.credentials,'GET',key)).status,403);
    assert.equal((await invoke(admin,'GET',foreign)).bytes.toString(),'unrelated');
    assert.equal((await invoke(sentinel,'GET',foreign)).bytes.toString(),'unrelated');
    assert.equal((await signedStorageRequest(endpoint,admin,'DELETE','/minio/admin/v3/delete-service-account',{accessKey:sentinel.accessKey})).status,204);
    assert.equal((await invoke(admin,'GET',key)).bytes.toString(),'owned');
  } finally {if(server.exitCode===null)server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});}
});
