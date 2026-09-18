import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,rm,chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadServiceSecrets } from './service-config.mjs';

test('service secret files reject interpreter injection and credentials not assigned to that service',async()=>{
  const root=await mkdtemp(join(tmpdir(),'concord-service-'));
  const prior=process.env.CONCORD_INSTALLATION_ID, token=process.env.RUNNER_TOKEN;
  process.env.CONCORD_INSTALLATION_ID='11111111-1111-4111-8111-111111111111';
  const path=join(root,'service.json');
  const input={version:'concord-service-secrets-v1',role:'api',uid:process.getuid(),installationId:process.env.CONCORD_INSTALLATION_ID,values:{RUNNER_TOKEN:'private-token'}};
  try{
    await writeFile(path,JSON.stringify(input),{mode:0o600});
    await loadServiceSecrets('api',path);assert.equal(process.env.RUNNER_TOKEN,'private-token');
    for(const values of [{NODE_OPTIONS:'--require /tmp/evil'},{RUNNER_SIGNING_KEY:'not-for-api'}]){await writeFile(path,JSON.stringify({...input,values}));await assert.rejects(loadServiceSecrets('api',path));}
    for (const values of [{}, {DATABASE_URL:'not-for-physical'}, {S3_ENDPOINT:'http://foreign:9000',S3_REGION:'us-east-1',S3_COMMAND_BUCKET:'concord-command-results',S3_ACCESS_KEY_ID:'test',S3_SECRET_ACCESS_KEY:'test'}]) {
      await writeFile(path,JSON.stringify({...input,role:'physical',values}));
      await assert.rejects(loadServiceSecrets('physical',path));
    }
    await writeFile(path,JSON.stringify(input));await chmod(path,0o660);await assert.rejects(loadServiceSecrets('api',path));
  }finally{if(prior===undefined)delete process.env.CONCORD_INSTALLATION_ID;else process.env.CONCORD_INSTALLATION_ID=prior;if(token===undefined)delete process.env.RUNNER_TOKEN;else process.env.RUNNER_TOKEN=token;await rm(root,{recursive:true,force:true});}
});
