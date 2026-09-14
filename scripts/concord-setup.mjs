#!/usr/bin/env node
import { readFile,open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { discoverHost, sourceManifest } from './concord-setup/discover.mjs';
import { planInstallation, digest } from './concord-setup/plan.mjs';
import { bootstrapCommand, frame, unframe } from './concord-setup/bootstrap.mjs';
import { coordinate } from './concord-setup/coordinator.mjs';
import { readRetainedLocator,retainedInvocation,describeInvocation } from './concord-setup/elevation.mjs';
import { createInterface } from 'node:readline/promises';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function main(args, output = process.stdout) {
  const [action = 'plan', ...rest] = args;
  if (action === '--help') {
    if(rest.length)throw Object.assign(Error('setup_arguments_invalid'),{exitCode:2});
    output.write('Usage: bash scripts/setup-runner-host.sh [plan|inspect --format text|json]\n       bash scripts/setup-runner-host.sh apply --plan /absolute/plan.json\n       bash scripts/setup-runner-host.sh resume\n       bash scripts/setup-runner-host.sh verify --level installed|ready|acceptance\nPlanning is read-only. Apply requires an executable qualified plan and an exact interactive confirmation. Installed, ready and physical acceptance are separate results. No --yes/--force, cleanup reset or checkout .env is used.\n');
    output.write('Emergency recovery: resume --clear-stop GENERATION requires confirmation and revalidates prerequisites before clearing that exact stop generation.\n');
    return 0;
  }
  const valid=['plan','inspect'].includes(action)?!rest.length||rest.length===2&&rest[0]==='--format'&&['text','json'].includes(rest[1]):action==='apply'?rest.length===2&&rest[0]==='--plan'&&rest[1].startsWith('/'):action==='resume'?rest.length===0||rest.length===2&&rest[0]==='--clear-stop'&&/^[1-9][0-9]*$/.test(rest[1])&&Number.isSafeInteger(Number(rest[1])):action==='verify'?rest.length===2&&rest[0]==='--level'&&['installed','ready','acceptance'].includes(rest[1]):false;
  if(!valid)throw Object.assign(Error('setup_arguments_invalid'),{exitCode:2});
  if(!args.length&&(!process.stdin.isTTY||!process.stdout.isTTY||!process.stderr.isTTY))throw Object.assign(Error('interactive_setup_required'),{exitCode:3});
  const loadPlan=async path=>{
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const stat=await file.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>1048576)throw Error('plan_file_invalid');return JSON.parse(await file.readFile('utf8'));}finally{await file.close();}
  };
  const confirm=async phrase=>{
    if(!process.stdin.isTTY||!process.stdout.isTTY||!process.stderr.isTTY)return false;
    const terminal=createInterface({input:process.stdin,output:process.stdout});
    try{return await terminal.question(`Type ${phrase} to authorize the displayed operations: `)===phrase;}catch{return false;}finally{terminal.close();}
  };
  const invoke=async(operation,payload,invocation)=>{
    if(!invocation||invocation.planHash!==payload.plan_hash)throw Error('elevation_binding_invalid');
    if(invocation.requestDigest!==digest({operation,sequence:0,...payload}))throw Error('elevation_request_changed');
    if(operation==='apply'&&invocation.helperDigest!==payload.plan.source.helperDigest)throw Error('approved_helper_changed');
    const result=spawnSync(invocation.executable,invocation.arguments,{cwd:'/',env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'},input:frame({operation,sequence:0,...payload}),maxBuffer:1048580,timeout:7200000,stdio:['pipe','pipe','inherit']});
    if(result.status!==0||result.error)throw Object.assign(Error('setup_helper_refused'),{exitCode:result.status===2?2:3});
    return unframe(result.stdout);
  };
  const preview=async envelope=>{
    output.write(`Concord pilot plan ${envelope.planHash}\n${JSON.stringify(envelope.plan,null,2)}\n`);
    if(envelope.state)output.write(`Retained progress: ${envelope.state.next} completed stages.\n`);
    if(envelope.state?.emergency)output.write(`Emergency condition: ${JSON.stringify(envelope.state.emergency)}\n`);
    if(envelope.invocation)output.write(describeInvocation(envelope.invocation));
  };
  const status=async()=>{
    const invocation=retainedInvocation(await readRetainedLocator());
    process.stderr.write(`Read-only retained installation inspection.\n${describeInvocation(invocation)}`);
    const value=await invoke('status',{plan_hash:invocation.planHash},invocation);
    if(value.planHash!==invocation.planHash)throw Error('retained_plan_changed');
    return {...value,invocation};
  };
  if(['apply','resume','verify'].includes(action)){
    const result=await coordinate({action,planPath:action==='apply'?rest[1]:undefined,level:action==='verify'?rest[1]:undefined,stopGeneration:action==='resume'&&rest[0]==='--clear-stop'?Number(rest[1]):undefined},{loadPlan,preview,confirm,invoke,source:sourceManifest,status});
    output.write(`${JSON.stringify(result,null,2)}\n`);return result.ok?0:3;
  }
  const format = rest[1] ?? 'text';
  const facts = await discoverHost();
  const source = await sourceManifest(root);
  const recipes = JSON.parse(await readFile(new URL('./concord-setup/qualified-fedora.json', import.meta.url), 'utf8'));
  const plan = planInstallation(facts, recipes, source);
  const hash = digest(plan);
  if(!args.length&&plan.executable){
    const result=await coordinate({action:'apply'},{loadPlan:async()=>({planHash:hash,plan}),preview,confirm,invoke,source:sourceManifest});
    output.write(`${JSON.stringify(result,null,2)}\n`);return result.ok?0:3;
  }
  if (action === 'inspect') {
    if (source.dirty || !source.helperDigest) throw Object.assign(Error('reviewed_helper_required'), { exitCode: 3 });
    const invocation = bootstrapCommand(join(root, 'tools/concord-setup-host/target/release/concord-setup-host'), source.helperDigest, hash, { operation:'inspect',sequence:0,plan_hash:hash,plan });
    // This command is explicit. `plan` never invokes sudo or an inactive daemon.
    process.stderr.write(`Read-only inspection.\n${describeInvocation(invocation)}`);
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw Object.assign(Error('inspection_terminal_required'), { exitCode: 3 });
    const result = spawnSync(invocation.executable, invocation.arguments, { cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C' }, input: frame({ operation: 'inspect', sequence: 0, plan_hash: hash, plan }), maxBuffer: 1048580, timeout: 120000, stdio: ['pipe', 'pipe', 'inherit'] });
    if (result.status !== 0 || result.error) throw Object.assign(Error('inspection_refused'), { exitCode: 3 });
    const inspection = unframe(result.stdout);
    if (inspection.plan_hash !== hash || inspection.version !== 'concord-host-inspection-v1' || inspection.helperDigest !== source.helperDigest || inspection.sourceHash !== digest(source.manifest) || inspection.boot_id !== facts.bootId || inspection.machine_id !== facts.machineId) throw Error('inspection_binding_invalid');
    const inspectedPlan = planInstallation({ ...facts, filesystems: inspection.filesystems, packages: inspection.packages, ...(typeof inspection.packageTransactionDigest === 'string' ? { packageTransactionDigest: inspection.packageTransactionDigest } : {}), privilegedInspection: inspection, blockers: facts.blockers.filter(reason => !['packages_unverified', 'storage_unverified'].includes(reason)) }, recipes, source);
    output.write(`${JSON.stringify({ planHash: digest(inspectedPlan), plan: inspectedPlan }, null, format === 'json' ? 2 : undefined)}\n`);
    return inspectedPlan.executable ? 0 : 3;
  }
  if (format === 'json') output.write(`${JSON.stringify({ planHash: hash, plan }, null, 2)}\n`);
  else {
    output.write(`Concord pilot read-only plan ${hash}\nSource ${source.commit}\nProject ${plan.deployment.project}\nBrowser ${plan.deployment.origin}\nWorkspace ${plan.paths.backing}: ${plan.storage.bytes} preallocated bytes; four 1 GiB slots\nExecutable: ${plan.executable ? 'yes' : 'no'}\n`);
    for (const blocker of plan.blockers) output.write(`BLOCKED ${blocker}\n`);
    output.write('No host state changed. Preview does not reserve ports or storage.\n');
    if(plan.blockers.includes('privileged_inspection_required'))output.write('Run inspect explicitly to request privileged read-only observations.\n');
  }
  return plan.executable ? 0 : 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    const reason = /^[a-z_]+$/.test(error.message) ? error.message : 'setup_failed';
    process.stderr.write(`FAIL ${reason}; retain /var/lib/concord/install/concord-pilot and inspect its status before retrying\n`);
    process.exitCode = error.exitCode ?? 1;
  }
}
