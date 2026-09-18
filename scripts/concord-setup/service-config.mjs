import { open, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import {assertEmergencyOpen} from './emergency-gate.mjs';

const allowed={
  api:['DATABASE_URL','PGPASSWORD','REPOSITORY_ENCRYPTION_KEY','RUNNER_TOKEN','RUNNER_VERIFICATION_TOKEN','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'],
  worker:['DATABASE_URL','PGPASSWORD','REPOSITORY_ENCRYPTION_KEY','RUNNER_TOKEN','RUNNER_SIGNING_KEY','RUNNER_VERIFICATION_TOKEN','PROVISIONING_FORGEJO_TOKEN','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'],
  runner:['RUNNER_TOKEN','RUNNER_SIGNING_KEY','RUNNER_VERIFICATION_TOKEN','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'],
  'command-transport':['ACCEPTANCE_PROXY_TOKEN'],
  physical:['S3_ENDPOINT','S3_REGION','S3_COMMAND_BUCKET','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'],
  'pilot-tool':['DATABASE_URL','DATABASE_ADMIN_URL','PGPASSWORD','DATABASE_ADMIN_PASSWORD','PILOT_ADMIN_PASSWORD','PILOT_REVIEWER_PASSWORD','PROVISIONING_FORGEJO_URL','PROVISIONING_FORGEJO_TOKEN','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'],
};
export async function loadServiceSecrets(role, path='/run/concord/service.json') {
  if(process.getuid()===0||!['api','worker','runner','pilot-tool','command-transport','physical'].includes(role))throw Error('pilot_service_identity_invalid');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||stat.mode&0o077||stat.size>65536)throw Error('pilot_service_file_untrusted');
    const value=JSON.parse(await file.readFile('utf8'));
    if(value.version!=='concord-service-secrets-v1'||value.role!==role||value.uid!==process.getuid()||value.installationId!==process.env.CONCORD_INSTALLATION_ID||Object.keys(value).sort().join(',')!=='installationId,role,uid,values,version'||!value.values||Array.isArray(value.values))throw Error('pilot_service_configuration_invalid');
    for(const [key,secret] of Object.entries(value.values)) {
      if(!allowed[role].includes(key)||typeof secret!=='string'||secret.length>8192||/[\x00-\x1f\x7f]/.test(secret))throw Error('pilot_service_secret_invalid');
    }
    if (role === 'physical' && (allowed.physical.some(key => !value.values[key]) || value.values.S3_ENDPOINT !== 'http://minio:9000' || value.values.S3_REGION !== 'us-east-1' || value.values.S3_COMMAND_BUCKET !== 'concord-command-results')) throw Error('pilot_physical_storage_invalid');
    Object.assign(process.env,value.values);
    return value;
  }finally{await file.close();}
}

export async function assertServiceStartup(role) {
  await assertEmergencyOpen('/run/concord/control/emergency',process.env.CONCORD_INSTALLATION_ID);
  const file=await open('/run/concord/control/startup.json',constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.uid!==0||stat.nlink!==1||stat.mode&0o022||stat.size>65536)throw Error('pilot_startup_untrusted');
    const value=JSON.parse(await file.readFile('utf8'));
    const boot=(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim();
    if(value.version!=='concord-startup-v1'||value.installationId!==process.env.CONCORD_INSTALLATION_ID||value.bootId!==boot||!(value.phase==='normal'||value.phase==='restoring'&&role==='runner'))throw Error('pilot_startup_blocked');
  }finally{await file.close();}
}
