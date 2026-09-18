import {createHash,createHmac,createCipheriv,createDecipheriv,pbkdf2Sync,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {open,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve,dirname} from 'node:path';
import {digest} from './plan.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const hmac=(key,value)=>createHmac('sha256',key).update(value).digest();
const encode=value=>encodeURIComponent(value).replace(/[!'()*]/g,char=>`%${char.charCodeAt(0).toString(16).toUpperCase()}`);

// madmin-go EncryptData algorithm 0x02, PBKDF2-SHA256/AES-256-GCM.
// SIO authenticates each 16 KiB block and separately marks the final block.
export function encryptUserRequest(password,bytes,salt=randomBytes(32),nonce=randomBytes(8)) {
  if(bytes.length>65536||salt.length!==32||nonce.length!==8)throw Error('fixture_storage_payload_invalid');
  const key=pbkdf2Sync(password,salt,8192,32,'sha256');
  const iv=Buffer.concat([nonce,Buffer.alloc(4)]);
  const authenticate=createCipheriv('aes-256-gcm',key,iv);authenticate.final();
  const aad=Buffer.concat([Buffer.from([0]),authenticate.getAuthTag()]);
  const chunks=[salt,Buffer.from([2]),nonce];
  for(let offset=0,index=1;offset<bytes.length||index===1;offset+=16384,index++) {
    aad[0]=offset+16384>=bytes.length?0x80:0;iv.writeUInt32LE(index,8);
    const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad);
    chunks.push(cipher.update(bytes.subarray(offset,offset+16384)),cipher.final(),cipher.getAuthTag());
  }
  return Buffer.concat(chunks);
}

export async function decryptAdminResponse(password,bytes) {
  if(bytes.length<57||bytes.length>262144||![0,1,2].includes(bytes[32]))throw Error('fixture_storage_ciphertext_invalid');
  const salt=bytes.subarray(0,32),id=bytes[32],nonce=bytes.subarray(33,41);
  const key=id===2?pbkdf2Sync(password,salt,8192,32,'sha256'):await createRequire(new URL('../../packages/auth/package.json',import.meta.url))('argon2').hash(password,{type:2,version:0x13,salt,memoryCost:65536,timeCost:1,parallelism:4,hashLength:32,raw:true});
  const algorithm=id===1?'chacha20-poly1305':'aes-256-gcm',iv=Buffer.concat([nonce,Buffer.alloc(4)]);
  const authenticate=createCipheriv(algorithm,key,iv,{authTagLength:16});authenticate.final();
  const aad=Buffer.concat([Buffer.from([0]),authenticate.getAuthTag()]),chunks=[];
  for(let offset=41,index=1;offset<bytes.length;offset+=16400,index++) {
    const chunk=bytes.subarray(offset,offset+16400);
    if(chunk.length<16)throw Error('fixture_storage_ciphertext_invalid');
    aad[0]=offset+16400>=bytes.length?0x80:0;iv.writeUInt32LE(index,8);
    const cipher=createDecipheriv(algorithm,key,iv,{authTagLength:16});cipher.setAAD(aad);cipher.setAuthTag(chunk.subarray(-16));
    chunks.push(cipher.update(chunk.subarray(0,-16)),cipher.final());
  }
  return Buffer.concat(chunks);
}

export async function signedStorageRequest(endpoint,credentials,method,path,query={},body=Buffer.alloc(0),dependencies={}) {
  const target=new URL(endpoint),date=(dependencies.now??(()=>new Date()))().toISOString().replace(/[:-]|\.\d{3}/g,''),day=date.slice(0,8);
  const search=Object.entries(query).map(([key,value])=>[encode(key),encode(value)]).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>`${key}=${value}`).join('&');
  const headers={host:target.host,'x-amz-content-sha256':sha(body),'x-amz-date':date};
  if(body.length)headers['content-type']='application/octet-stream';
  const names=Object.keys(headers).sort();
  const canonical=[method,path,search,names.map(name=>`${name}:${headers[name]}\n`).join(''),names.join(';'),headers['x-amz-content-sha256']].join('\n');
  const scope=`${day}/us-east-1/s3/aws4_request`;
  const key=hmac(hmac(hmac(hmac(`AWS4${credentials.secretKey}`,day),'us-east-1'),'s3'),'aws4_request');
  headers.authorization=`AWS4-HMAC-SHA256 Credential=${credentials.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(key,`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha(canonical)}`).toString('hex')}`;
  const response=await (dependencies.fetch??fetch)(`${target.origin}${path}${search?'?'+search:''}`,{method,headers,...(body.length?{body}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});
  const chunks=[];let size=0;for await(const bytes of response.body??[]){size+=bytes.length;if(size>262144)throw Error('fixture_storage_response_invalid');chunks.push(bytes);}
  const bytes=Buffer.concat(chunks),text=bytes.toString();
  let value;try{value=JSON.parse(text);}catch{value=null;}
  const code=value?.Code??/<Code>([^<]+)<\/Code>/.exec(text)?.[1];
  return {status:response.status,value,code,bytes};
}

const normalizedPolicy = policy => {
  if(!policy||Object.keys(policy).sort().join()!=='Statement,Version'||policy.Version!=='2012-10-17'||!Array.isArray(policy.Statement))throw Error('fixture_storage_policy_changed');
  return {Version:policy.Version,Statement:policy.Statement.map(statement=>{
    if(Object.keys(statement).some(key=>!['Effect','Action','Resource','Sid'].includes(key)))throw Error('fixture_storage_policy_changed');
    return {Sid:statement.Sid??'',Effect:statement.Effect,Action:[statement.Action].flat().sort(),Resource:[statement.Resource].flat().sort()};
  }).sort((a,b)=>digest(a).localeCompare(digest(b)))};
};

export async function manageFixtureStorage(input,action,dependencies={}) {
  if(!['ensure','revoke'].includes(action)||input.version!=='concord-fixture-storage-request-v1'||!/^cf[a-f0-9]{18}$/.test(input.credentials?.accessKey)||!/^concord-fixture-[a-f0-9-]{36}$/.test(input.policyName)||input.policyName!==`concord-fixture-${input.fixtureId}`||digest(input.policy)!==input.policyDigest)throw Error('fixture_storage_request_invalid');
  if(![input.fixtureId,input.poolId,input.installationId].every(value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value))||input.credentials.accessKey!==`cf${input.fixtureId.replaceAll('-','').slice(0,18)}`||!/^[A-Za-z0-9_-]{40}$/.test(input.credentials.secretKey))throw Error('fixture_storage_identity_invalid');
  const request=(method,path,query,body)=>signedStorageRequest(input.endpoint,input.admin,method,`/minio/admin/v3/${path}`,query,body,dependencies);
  const expect=(response,status=200)=>{if(response.status!==status)throw Object.assign(Error('fixture_storage_provider_refused'),{status:response.status,providerCode:response.code});return response;};
  const sid=`cf${input.installationId.replaceAll('-','')}${input.fixtureId.replaceAll('-','')}`;
  if(input.policy.Statement?.length!==1||input.policy.Statement[0].Sid!==sid)throw Error('fixture_storage_policy_changed');
  const missingUser=response=>response.status===404&&response.code==='XMinioAdminNoSuchUser';
  const missingPolicy=response=>response.status===404&&response.code==='XMinioAdminNoSuchPolicy';
  const inspect=async()=>request('GET','user-info',{accessKey:input.credentials.accessKey});
  const inspectPolicy=async()=>request('GET','info-canned-policy',{name:input.policyName});
  const verify=async response=>{
    const actual=expect(response).value;
    if(!['',input.policyName].includes(actual.policyName??'')||actual.status!=='enabled'||(actual.memberOf??[]).length)throw Error('fixture_storage_policy_changed');
    // MinIO's S3 path authenticates the signature before policy evaluation.
    // An empty policy after an interrupted creation may deny this GET, but
    // a wrong secret must still produce a signature error, never adoption.
    const proof=await signedStorageRequest(input.endpoint,input.credentials,'GET',`/concord-command-results/runtime-probes/${input.poolId}`,{},Buffer.alloc(0),dependencies);
    const unassigned=!(actual.policyName??'');
    if(proof.status!==200&&!(proof.status===404&&proof.code==='NoSuchKey')&&!(unassigned&&proof.status===403&&proof.code==='AccessDenied'))throw Error('fixture_storage_credentials_changed');
  };
  let current=await inspect();
  const policy=await inspectPolicy();
  if(!missingPolicy(policy)&&digest(normalizedPolicy(expect(policy).value))!==digest(normalizedPolicy(input.policy)))throw Error('fixture_storage_policy_changed');
  if(!missingUser(current))await verify(current);
  if(action==='revoke') {
    if(!missingUser(current))expect(await request('DELETE','remove-user',{accessKey:input.credentials.accessKey}));
    if(!missingPolicy(policy))expect(await request('DELETE','remove-canned-policy',{name:input.policyName}));
    if(!missingUser(await inspect())||!missingPolicy(await inspectPolicy()))throw Error('fixture_storage_revocation_unverified');
    return {version:'concord-fixture-storage-v1',fixtureId:input.fixtureId,policyDigest:input.policyDigest,phase:'revoked'};
  }
  if(missingPolicy(policy)) {
    if(!missingUser(current))throw Error('fixture_storage_policy_missing');
    expect(await request('PUT','add-canned-policy',{name:input.policyName},Buffer.from(JSON.stringify(input.policy))));
  }
  if(missingUser(current)) {
    expect(await request('PUT','add-user',{accessKey:input.credentials.accessKey},encryptUserRequest(input.admin.secretKey,Buffer.from(JSON.stringify({secretKey:input.credentials.secretKey,status:'enabled',policy:input.policyName})))));
    current=await inspect();await verify(current);
  }
  if(current.value.policyName!==input.policyName) {
    const attached=await request('POST','idp/builtin/policy/attach',{},encryptUserRequest(input.admin.secretKey,Buffer.from(JSON.stringify({policies:[input.policyName],user:input.credentials.accessKey}))));
    if(![200,201,204].includes(attached.status))throw Error('fixture_storage_assignment_refused');
    current=await inspect();await verify(current);
  }
  if(current.value.policyName!==input.policyName)throw Error('fixture_storage_assignment_unverified');
  return {version:'concord-fixture-storage-v1',fixtureId:input.fixtureId,policyDigest:input.policyDigest,phase:'issued'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const file=await open('/run/concord/fixture-storage.json',constants.O_RDONLY|constants.O_NOFOLLOW);
    let input;try{const stat=await file.stat();if(process.getuid()===0||!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||stat.mode&0o077||stat.size>65536)throw Error();input=JSON.parse(await file.readFile('utf8'));}finally{await file.close();}
    if(input.endpoint!=='http://minio:9000')throw Error();
    const result=await manageFixtureStorage(input,process.argv[2]);
    const target=`/var/lib/concord/acceptance/${input.fixtureId}/reports/storage-${process.argv[2]}.json`;
    const temporary=`${target}.${process.pid}.tmp`;
    const output=await open(temporary,'wx',0o600);try{await output.writeFile(JSON.stringify(result));await output.sync();}finally{await output.close();}
    await rename(temporary,target);
    const parent=await open(dirname(target),'r');try{await parent.sync();}finally{await parent.close();}
    process.stdout.write(JSON.stringify(result)+'\n');
  }catch{console.error('fixture_storage_refused');process.exitCode=3;}
}
