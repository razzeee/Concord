import { createHash, randomUUID } from 'node:crypto';
import { createDockerSession } from './docker-session.mjs';
import { createProviderExecutor } from './providers.mjs';
import { digest } from './plan.mjs';
import { createMaintenanceController } from './maintenance-controller.mjs';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dockerLaunchEngine } from './docker-launch.mjs';
import { launchOwnedActor } from './owned-launch.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const IMAGE = /^[-a-z0-9./:_]+@sha256:[a-f0-9]{64}$/;
const ROOT_KINDS = new Set(['artifact', 'secret', 'read-secret', 'identity', 'effect', 'maintenance', 'build-images', 'host-observation', 'fixture-prepare', 'fixture-publish', 'fixture-read', 'physical-owner', 'fixture-reclaim', 'provider-config', 'space', 'space-complete','replacement-begin','replacement-finish']);

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const json = output => {
  const lines = String(output ?? '').trim().split('\n').filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    try { return JSON.parse(lines[index]); } catch {}
  }
  throw Error('operator_tool_output_invalid');
};
const safeKey = value => `operator:${String(value[0])}:${String(value[1])}:${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)}`;

function checkContext(context) {
  if (!object(context) || !UUID.test(context.installationId) || !HASH.test(context.sourceHash) || context.plan?.deployment?.docker?.endpoint !== undefined && !context.plan.deployment.docker.endpoint.startsWith('unix:///')) throw Error('operator_effect_context_invalid');
}

function commandImage(context) {
  const value = context.commandImage ?? context.receipts?.['stage:images']?.receipt?.images?.commandImage;
  if (!IMAGE.test(value ?? '')) throw Error('operator_command_image_unqualified');
  return value;
}

function databaseIdentity(context) {
  return context.database ?? context.identities?.database ?? context.receipts?.['stage:stores']?.receipt?.database;
}

function inventory(context, bootstrap) {
  const account = context.plan.account;
  const filesystemUuid = context.filesystemUuid ?? context.identities?.filesystemUuid;
  const state = object(bootstrap?.state) ? bootstrap.state : bootstrap;
  if (!UUID.test(context.poolId ?? context.identities?.poolId ?? '') || !UUID.test(state?.journalId ?? '') || !HASH.test(state?.markerId ?? '') || !UUID.test(filesystemUuid ?? '') || !account || !Number.isInteger(account.subuidStart) || !Number.isInteger(account.subgidStart)) throw Error('operator_pool_identity_missing');
  const poolId = context.poolId ?? context.identities.poolId;
  const uid = Number(context.identities?.mappedUid1000), gid = Number(context.identities?.mappedGid1000);
  if (uid !== account.subuidStart + 999 || gid !== account.subgidStart + 999) throw Error('operator_rootless_mapping_changed');
  const slots = (context.plan.storage?.slots ?? []).map(slot => ({ id: slot.id, path: `/srv/concord-workspaces/${slot.id}`, projectId: slot.projectId, uid, gid, bytes: slot.bytes }));
  return { version: 'command-pool-v2', poolId, engineKind: 'rootless-podman', markerId: state.markerId, journalId: state.journalId, serviceUid: context.serviceUid ?? account.uid, serviceGid: context.serviceGid ?? account.gid, subordinateUidStart: account.subuidStart, subordinateGidStart: account.subgidStart, socket: `/run/user/${context.serviceUid ?? account.uid}/podman/podman.sock`, workspaceRoot: '/srv/concord-workspaces', filesystemUuid, sourceRoot: '/srv/concord-runner/command-sources', slots };
}

function writerRecords(session, rows) {
  const services = ['api', 'worker', 'runner', 'web', 'command-transport'];
  return rows.filter(row => services.includes(row.Config?.Labels?.['com.docker.compose.service'])).map(row => {
    const service = row.Config.Labels['com.docker.compose.service'];
    return { kind: 'docker', id: row.Id, imageId: row.Image, context: session.input.context ?? 'default', project: session.input.project, service, role: ['web', 'command-transport'].includes(service) ? 'proxy' : service, stoppedGeneration: row.State.FinishedAt };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

export function createLocalEffects(rawContext, rootRpc, dependencies = {}) {
  const context = rawContext;
  checkContext(context);
  if (typeof rootRpc !== 'function') throw Error('operator_root_rpc_invalid');
  let docker = dependencies.docker;
  const getDocker = () => docker ??= createDockerSession({ endpoint: context.plan.deployment.docker.endpoint, daemonId: context.plan.deployment.docker.id, context: context.plan.deployment.docker.context, project: context.plan.deployment.project, installationId: context.installationId, snapshotRoot: context.snapshotRoot, deploymentDir: context.deploymentDir, serviceUid: context.serviceUid, serviceGid: context.serviceGid }, {
    run: dependencies.runDocker,dockerConfig:dependencies.dockerConfig,
    registerActor:data=>rootRpc('early-actor',data),retireActor:data=>rootRpc('early-actor-retire',data),
    beginOperation:data=>rootRpc('daemon-operation',data),completeOperation:data=>rootRpc('daemon-operation-complete',data),
    beginReplacement:()=>rootRpc('replacement-begin',{}),finishReplacement:key=>rootRpc('replacement-finish',{key}),
    reserve:async key=>{if((await rootRpc('space',{key})).reserved!==true)throw Error('docker_space_unverified');},complete:async key=>{if((await rootRpc('space-complete',{key})).completed!==true)throw Error('docker_space_unverified');}
  });
  const root = (kind, data) => rootRpc(kind, data);
  let observation = 0;
  const localEffect = async (key, work) => {
    const prefix = context.acceptanceId ? `acceptance:${context.acceptanceId}:${context.stage}:` : `operator:${context.stage}:`;
    const prior = context.effects?.[`${prefix}${key}`] ?? context.effects?.[key];
    if (prior?.phase === 'verified') {
      if (prior.receipt?.result === undefined) throw Error('operator_effect_result_missing');
      if (prior.receipt.id && getDocker().removeOneShot) await getDocker().removeOneShot(prior.receipt.id);
      return prior.receipt.result;
    }
    await root('effect', { key, phase: 'intent', receipt: { version: 'concord-operator-intent-v1', sourceHash: context.sourceHash, name: `concord-task-${digest([context.sourceHash, key]).slice(0, 32)}` } });
    const result = await work();
    const publicReceipt = result.receipt ? { ...result.receipt, result: result.value } : { result };
    await root('effect', { key, phase: 'verified', receipt: publicReceipt });
    context.effects??={};
    context.effects[`${prefix}${key}`]={phase:'verified',receipt:publicReceipt};
    if (result.receipt?.id && getDocker().removeOneShot) await getDocker().removeOneShot(result.receipt.id);
    return result.value ?? result;
  };
  const application = async data => {
    data = JSON.parse(JSON.stringify(data));
    const query = ['identity', 'maintenance-state', 'assess_pg', 'forgejo-identity', 'verify-users', 'verify-workspace'].includes(data.action);
    const key = safeKey(['application', data.action, digest(data), ...(query ? [context.sequence ?? 0, observation++] : [])]);
    return localEffect(key, async () => {
    const result = await getDocker().runServiceReceipt('pilot-tool', [], JSON.stringify(data), { name: `concord-task-${digest([context.sourceHash, key]).slice(0, 32)}`, inputDigest: digest(data) });
    return { value: json(result.output), receipt: { kind: 'application-one-shot', action: data.action, ...result.receipt } };
    });
  };
  let provider;
  let maintenance;
  const getMaintenance = () => maintenance ??= createMaintenanceController(context, {
    application: data => application({ ...data, database: databaseIdentity(context) }),
    docker: getDocker(),
    publish: data => root('maintenance', data),
    recordServices: async () => root('artifact', { name: 'service-control.json', content: JSON.stringify(await getDocker().serviceConfiguration(context.sourceHash)), secret: false }),
  });
  const getProvider = () => provider ??= createProviderExecutor(context, { docker: getDocker(), request: root, application });

  const publish = async (name, value, kind = 'artifact') => root(kind, { name, content: typeof value === 'string' ? value : JSON.stringify(value), secret: false });
  const runtimeRequest = async (action, data) => {
    const account = context.plan.account;
    const epoch = data.epoch ?? context.runtimeEpoch ?? (UUID.test(context.activationId ?? '') ? context.activationId : randomUUID());
    const request = { version: 'concord-runtime-operator-v1', installationId: context.installationId, action, epoch, serviceUid: context.serviceUid ?? account.uid, serviceGid: context.serviceGid ?? account.gid, storeId: context.storeId ?? context.identities?.storeId, sourceStoreId: context.sourceStoreId ?? context.identities?.sourceStoreId, poolId: context.poolId ?? context.identities?.poolId, image: commandImage(context) };
    for (const value of [request.storeId, request.sourceStoreId, request.poolId]) if (!UUID.test(value ?? '')) throw Error('operator_runtime_identity_missing');
    await publish('runtime-request.json', request);
    return { request, epoch };
  };
  const liveAssessment = async nonce => {
    const postgres = await application({ action: 'assess_pg', database: databaseIdentity(context) });
    const rows = await getDocker().inspect(await getDocker().listOwned());
    const inventory = writerRecords(getDocker(), rows);
    const projectWriterIds = inventory.map(writer => writer.id).sort();
    const writers = rows.filter(row => projectWriterIds.includes(row.Id)).map(row => ({ id: row.Id, generation: row.State.FinishedAt, stopped: row.State.Running === false && row.State.Pid === 0, neverStarted: row.State.Status === 'created' && row.State.StartedAt === '0001-01-01T00:00:00Z' && row.State.FinishedAt === '0001-01-01T00:00:00Z' && row.RestartCount === 0 }));
    const observation = { version: 'concord-live-assessment-v1', nonce, postgres, writers, projectWriterIds, inventory };
    await root('host-observation', { name: 'live-assessment.json', content: JSON.stringify(observation), secret: false });
    return observation;
  };
  const freshQuiescence = async observation => {
    const metadata = observation.postgres?.metadata;
    const bootId = context.bootId ?? context.plan.host?.bootId;
    if (!metadata || !UUID.test(bootId ?? '')) throw Error('operator_quiescence_identity_missing');
    const writers = observation.inventory;
    const infrastructure = context.receipts?.['stage:infrastructure']?.receipt?.volumes?.volumes ?? [];
    const stores = context.receipts?.['stage:stores']?.receipt ?? {};
    const volumes = ['postgres-data', 'minio-data', 'forgejo-data'].map(name => {
      const found = infrastructure.filter(value => value.name === name);
      if (found.length !== 1 || found[0].id !== `${context.plan.deployment.project}_${name}` || found[0].labels?.['concord.installation'] !== context.installationId) throw Error('operator_volume_receipt_missing');
      return { name, receipt: digest(found[0]) };
    });
    let installation = { version: 'concord-fresh-installation-v1', id: context.installationId, planHash: context.planHash, sourceHash: context.sourceHash, database: { database: metadata.database, databaseOid: metadata.database_oid, systemIdentifier: metadata.system_identifier }, bootId, writers: writers.map(writer => writer.id), volumes, stores: { signed: stores.runtime?.files?.signed?.sha256, source: stores.runtime?.files?.source?.sha256, queue: stores.queues?.queueDigest } };
    if (![installation.stores.signed, installation.stores.source, installation.stores.queue].every(value => HASH.test(value ?? ''))) throw Error('operator_store_receipt_missing');
    const retained = await root('host-observation', { name: 'fresh-installation.json', content: JSON.stringify(installation), secret: false });
    installation = retained.value ?? installation;
    const evidence = { version: 'command-fresh-quiescence-v1', deployment: { id: context.plan.deployment.project, root: '/srv/concord-runner', legacyRuntime: null, database: metadata.database, databaseOid: metadata.database_oid, systemIdentifier: metadata.system_identifier, bootId }, writers, transports: { epoch: randomUUID(), settledAt: new Date().toISOString(), pending: [], ownerIds: writers.map(writer => writer.id) }, installation };
    const published = await root('host-observation', { name: 'fresh-quiescence.json', content: JSON.stringify(evidence), secret: false });
    return published.value ?? evidence;
  };
  const runtime = async data => {
    const key = safeKey(['runtime', data.action, context.installationId, ...(data.action.startsWith('verify_') || data.action === 'assess' ? [context.sequence ?? 0, observation++] : [])]);
    return localEffect(key, async () => {
    const { request, epoch } = await runtimeRequest(data.action, data);
    if (data.action === 'activate') {
      const assessment = data.context?.assessment ?? context.assessment ?? context.receipts?.['stage:quiesce']?.receipt?.assessment;
      if (!assessment?.digest) throw Error('operator_activation_assessment_missing');
      const boot = context.receipts?.['stage:bootstrap']?.receipt;
      const inventoryDigest = context.receipts?.['stage:finalize_pool']?.receipt?.pool?.inventoryDigest;
      if (!HASH.test(inventoryDigest ?? '')) throw Error('operator_finalized_inventory_missing');
      const activation = { version: 'command-engine-activation-v1', activationId: context.activationId ?? context.identities?.activationId, storeId: request.storeId, journalId: boot?.journalId ?? boot?.state?.journalId, poolId: request.poolId, markerId: boot?.markerId ?? boot?.state?.markerId, engineKind: 'rootless-podman', serviceUid: request.serviceUid, serviceGid: request.serviceGid, inventoryDigest, assessmentDigest: assessment.digest };
      if (!UUID.test(activation.activationId ?? '') || !UUID.test(activation.journalId ?? '') || !HASH.test(activation.markerId ?? '')) throw Error('operator_activation_identity_missing');
      await publish('assessment.json', assessment);
      await publish('activation.json', activation);
    }
    const result = await getDocker().runInteractiveReceipt('runtime-tool', ['scripts/concord-setup/runtime-tool.mjs'], JSON.stringify({ action: data.action, epoch, ...(data.nonce ? { nonce: data.nonce } : {}) }) + '\n', async (message, stdin) => {
      if (message.event === 'result') return;
      if (message.event !== 'reassess' || !UUID.test(message.nonce ?? '')) throw Error('operator_runtime_event_invalid');
      await liveAssessment(message.nonce);
      stdin.write(`${JSON.stringify({ nonce: message.nonce })}\n`);
    }, { user: `${request.serviceUid}:${request.serviceGid}`, name: `concord-task-${digest([context.sourceHash, key]).slice(0, 32)}`, inputDigest: digest(request) });
    const terminal = result.events.find(event => event.event === 'result');
    if (!terminal?.result) throw Error('operator_runtime_result_missing');
    let value = terminal.result;
    if (data.action === 'bootstrap') {
      const pool = inventory(context, value);
      await publish('runner-pool.json', pool);
      value = { ...value, inventory: pool };
    }
    return { value, receipt: { kind: 'runtime-one-shot', action: data.action, ...result.receipt } };
    });
  };
  const verifyStage = async ({ stage, receipt }) => {
    if (stage === 'images') return getDocker().verifyImages(receipt);
    if (stage === 'infrastructure') { await getDocker().verifyInfrastructure(); await getDocker().startInfrastructure(); return getDocker().verifyInfrastructure(); }
    if (stage === 'secrets') {
      for (const name of ['database-admin', 'database', 'minio_admin_user', 'minio_admin_password', 'repository_encryption', 'runner_bearer', 'runner_signing', 'runner_verification', 'administrator', 'reviewer', 'transport']) await root('read-secret', { name });
      return { verified: true };
    }
    if (stage === 'ready') {
      if (receipt?.scope !== 'runner-only') throw Error('operator_readiness_scope_invalid');
      return getDocker().verifyRunner();
    }
    if (stage === 'stores') {
      const database = receipt?.database ?? databaseIdentity(context);
      const actual = await application({ action: 'identity', database });
      if (!database || ['name','oid','system_identifier'].some(key => actual[key] !== database[key])) throw Error('operator_database_changed');
      return runtime({ action: 'verify_stores' });
    }
    if (stage === 'bootstrap') {
      const current = await runtime({ action: 'verify_bootstrap' });
      if (['poolId','journalId','markerId','serviceUid','serviceGid','image'].some(key => current[key] !== receipt[key])) throw Error('operator_bootstrap_changed');
      return current;
    }
    if (stage === 'finalize_pool') {
      await runtime({ action: 'verify_pool' });
      return getDocker().verifyServices(['api', 'worker', 'runner', 'web', 'command-transport']);
    }
    if (stage === 'activate') return runtime({ action: 'verify_activation' });
    if (stage === 'preflight') {
      const fixtureId = context.fixtureId ?? context.identities.fixtureId;
      const current = await getMaintenance()({ phase: 'status', fixtureId });
      if (current.phase === 'normal') await getMaintenance()({ phase: 'normal', fixtureId });
      else { await getMaintenance()({ phase: 'initialize', fixtureId }); await getDocker().startServices(['runner']); }
      return getDocker().verifyRunner();
    }
    if (stage === 'quiesce') {
      if (context.receipts?.['stage:activate']?.phase === 'verified') return runtime({ action: 'verify_activation' });
      const nonce = randomUUID();
      await liveAssessment(nonce);
      const current = await runtime({ action:'assess', nonce });
      if (current.digest !== receipt.assessment?.digest) throw Error('operator_assessment_changed');
      return { verified:true };
    }
    if (['physical_acceptance', 'browser_acceptance'].includes(stage)) {
      const level = stage === 'physical_acceptance' ? 'physical' : 'browser';
      if (receipt?.status !== 'passed' || receipt.sourceHash !== context.sourceHash) throw Error('operator_acceptance_receipt_invalid');
      const report = await root('fixture-read', { name: `${level}-report.json` });
      const passed = level === 'physical' ? report.value?.numPassedTests : report.value?.stats?.expected;
      if (!report.identity || !HASH.test(report.sha256 ?? '') || passed !== receipt.tests?.passed || passed < 1 || (level === 'physical' ? report.value.numFailedTests !== 0 || report.value.numTotalTests !== passed : report.value.stats.unexpected !== 0 || report.value.stats.flaky !== 0 || report.value.stats.skipped !== 0)) throw Error('operator_acceptance_report_changed');
      return { verified: true };
    }
    if (stage === 'onboarding') {
      if (!Array.isArray(receipt.workspaces) || receipt.workspaces.length !== 2 || new Set(receipt.workspaces.map(value => value.workspaceId)).size !== 2) throw Error('operator_workspace_receipt_invalid');
      const users = await application({ action: 'verify-users', installation: { id: context.installationId }, database: databaseIdentity(context) });
      if (digest(users) !== digest(receipt.users)) throw Error('operator_user_identity_changed');
      for (const workspace of receipt.workspaces ?? []) await application({ action: 'verify-workspace', installation: { id: context.installationId }, fixtureId: workspace.workspaceId, database: databaseIdentity(context) });
      return { verified: true };
    }
    throw Error('operator_stage_verification_unknown');
  };

  return async function request(kind, data = {}) {
    if(kind==='fixture-storage') {
      const {fixtureId,action}=data,storage=context.receipts.fixtureStorage;
      if(!UUID.test(fixtureId??'')||fixtureId!==context.fixtureId||!['ensure','revoke'].includes(action)||!storage||storage.requestPath!==`${context.deploymentDir}/fixtures/${fixtureId}/provider.json`||!HASH.test(storage.policyDigest))throw Error('fixture_storage_context_invalid');
      if(action==='revoke'&&context.receipts.fixtureReclaimed!==true)throw Error('fixture_storage_cleanup_unverified');
      const effects=Object.values(context.effects??{}).map(effect=>effect.receipt);
      const resultKey=`fixture-storage:${fixtureId}:${action}`,launchKey=`fixture-storage-launch:${fixtureId}:${action}`;
      const prior=effects.find(receipt=>receipt?.kind==='fixture-storage'&&receipt.fixtureId===fixtureId&&receipt.phase===(action==='ensure'?'issued':'revoked'));
      const revoked=effects.find(receipt=>receipt?.kind==='fixture-storage'&&receipt.fixtureId===fixtureId&&receipt.phase==='revoked');
      if(action==='ensure'&&revoked)return revoked;
      const previousReceipt=effects.find(receipt=>receipt?.kind==='fixture-storage-launch'&&receipt.fixtureId===fixtureId&&receipt.action===action);
      let previous=previousReceipt?.state,attempt=previousReceipt?.attempt??0;
      if(!Number.isSafeInteger(attempt)||attempt<0)throw Error('fixture_storage_attempt_invalid');
      const operator=context.plan.host.operator, image=context.receipts['stage:images'].receipt.loaded.worker.id;
      const reportRoot=`/var/lib/concord/acceptance/${fixtureId}/reports`;
      const name=()=>`concord-storage-${action}-${fixtureId}-${attempt}`;
      const args=['--host',context.plan.deployment.docker.endpoint,'create','--name',name(),'--user',`${operator.uid}:${operator.gid}`,'--restart','no','--log-driver','none','--pull','never','--label',`concord.installation=${context.installationId}`,'--label',`concord.fixture.role=storage-${action}`,'--label',`concord.acceptance.fixture=${fixtureId}`,'--security-opt','no-new-privileges','--cap-drop','ALL','--read-only','--network','concord-pilot_default','--tmpfs','/tmp:rw,nosuid,nodev','--mount',`type=bind,src=${storage.requestPath},dst=/run/concord/fixture-storage.json,readonly`,'--mount',`type=bind,src=${reportRoot},dst=${reportRoot}`,image,'node','scripts/concord-setup/fixture-storage.mjs',action];
      const environment={PATH:'/usr/bin:/bin',LANG:'C'};
      const makeEngine=()=>dockerLaunchEngine(args,environment,async args=>({code:0,stdout:await getDocker().raw(args)}));
      let engine=await makeEngine();
      const record=async state=>{
        const receipt={kind:'fixture-storage-launch',fixtureId,action,attempt,state};
        await root('effect',{key:launchKey,phase:'verified',receipt});context.effects??={};context.effects[launchKey]={phase:'verified',receipt};
      };
      const remove=async identity=>{
        const actor=await engine.find(name());
        if(!actor)return;
        await engine.verify(actor);if(digest(actor.identity)!==digest(identity)||actor.phase!=='exited')throw Error('fixture_storage_actor_changed');
        await getDocker().raw(['--host',context.plan.deployment.docker.endpoint,'container','rm',identity.id]);
      };
      if(prior){if(!previous)throw Error('fixture_storage_launch_missing');await remove(previous.identity);return prior;}
      if(previous?.identity) {
        const actor=await engine.find(name());
        if(actor){await engine.verify(actor);if(digest(actor.identity)!==digest(previous.identity))throw Error('fixture_storage_actor_changed');}
        if(previous.phase==='failed'||actor?.phase==='exited'&&actor.row.State.ExitCode!==0) {
          previous={...previous,phase:'failed'};await record(previous);
          await root('effect',{key:`${launchKey}:failed:${attempt}`,phase:'verified',receipt:{kind:'fixture-storage-failed-attempt',fixtureId,action,attempt,identity:previous.identity}});
          await remove(previous.identity);attempt++;previous=undefined;args[4]=name();engine=await makeEngine();
        }
      }
      const launched=await launchOwnedActor({name:name(),fixtureId,action,sourceHash:context.sourceHash,image:engine.image,configurationDigest:engine.configurationDigest},previous,engine,record);
      const status=await getDocker().raw(['--host',context.plan.deployment.docker.endpoint,'wait',launched.actor.identity.id]);
      const actor=await engine.inspect(launched.actor.identity.id);await engine.verify(actor);
      if(actor.phase!=='exited'||digest(actor.identity)!==digest(launched.state.identity)||actor.startedAt!==launched.state.startedAt)throw Error('fixture_storage_actor_changed');
      if(String(status).trim()!=='0'||actor.row.State.ExitCode!==0||actor.row.State.OOMKilled){await launched.save({phase:'failed'});throw Error('fixture_storage_process_failed');}
      const file=await open(`${reportRoot}/storage-${action}.json`,constants.O_RDONLY|constants.O_NOFOLLOW);
      let result;try{const info=await file.stat();if(!info.isFile()||info.uid!==operator.uid||info.nlink!==1||info.mode&0o077||info.size>4096)throw Error('fixture_storage_result_untrusted');result=JSON.parse(await file.readFile('utf8'));}finally{await file.close();}
      if(result.version!=='concord-fixture-storage-v1'||result.fixtureId!==fixtureId||result.policyDigest!==storage.policyDigest||result.phase!==(action==='ensure'?'issued':'revoked'))throw Error('fixture_storage_result_changed');
      const receipt={kind:'fixture-storage',...result};await root('effect',{key:resultKey,phase:'verified',receipt});context.effects[resultKey]={phase:'verified',receipt};
      await remove(actor.identity);return receipt;
    }
    if (kind === 'maintenance') return getMaintenance()(data);
    if(kind==='resume-browser-transport')return getDocker().resumeTransport();
    if (kind === 'browser-transport') {
      const fixture = context.receipts.fixture;
      if (!fixture || fixture.fixtureId !== context.fixtureId) throw Error('operator_browser_fixture_missing');
      const drain = await getMaintenance()({ phase: 'draining', fixtureId: fixture.fixtureId });
      const deployment = context.deploymentDir;
      const bind = (source, target, readOnly = true) => ({ type: 'bind', source, target, read_only: readOnly, bind: { create_host_path: false } });
      const volumes = [bind(`${deployment}/services/command-transport.json`, '/run/concord/service.json'), bind(`${deployment}/maintenance`, '/run/concord/control'), bind(`${deployment}/maintenance`, `${deployment}/maintenance`), bind(`${deployment}/fixtures/${fixture.fixtureId}/physical.json`, '/run/concord/fixture.json'), bind(`/var/lib/concord/acceptance/${fixture.fixtureId}/transport`, `/var/lib/concord/acceptance/${fixture.fixtureId}/transport`, false)];
      const content = `services:\n  worker:\n    environment:\n      RUNNER_URL: http://command-transport:4103\n  command-transport:\n    environment:\n      CONCORD_PILOT_FIXTURE: /run/concord/fixture.json\n    volumes: !override ${JSON.stringify(volumes)}\n`;
      await publish('acceptance-transport.yaml', content);
      await getDocker().configureTransport();
      await root('artifact',{name:'service-control.json',content:JSON.stringify(await getDocker().serviceConfiguration(context.sourceHash)),secret:false});
      await getMaintenance()({ phase: 'restoring', fixtureId: fixture.fixtureId, owner: null, drain });
      return getMaintenance()({ phase: 'normal', fixtureId: fixture.fixtureId });
    }
    if (ROOT_KINDS.has(kind)||['early-actor','early-actor-retire','daemon-operation','daemon-operation-complete'].includes(kind)) return root(kind, data);
    if (kind === 'docker') return getDocker().raw(data.args, data.options);
    if (kind === 'record-services') return root('artifact', { name: 'service-control.json', content: JSON.stringify(await getDocker().serviceConfiguration(context.sourceHash)), secret: false });
    if (kind === 'upstream-images') {
      const images = {};
      for (const role of ['postgres', 'minio', 'forgejo', 'mc']) {
        const reference = context.plan.qualification.images[role];
        images[role] = await localEffect(`upstream-image:${role}`, () => getDocker().pullQualifiedImage(reference,role));
      }
      return images;
    }
    if (kind === 'application') return application(data);
    if (kind === 'provider') {
      if (data.provider !== 'forgejo' || data.operation !== 'managed-repository' || !UUID.test(data.workspaceId ?? '') || typeof data.marker !== 'string') throw Error('operator_provider_request_invalid');
      return application({ action: 'managed-repository', repositoryName: `concord-${data.workspaceId.slice(0, 8)}-context`, workspaceId: data.workspaceId, marker: data.marker });
    }
    if (kind === 'provider-bootstrap') return { postgres: await getProvider().postgres(), minio: await getProvider().minio(), forgejo: await getProvider().forgejo() };
    if (kind === 'runtime') return runtime(data);
    if (kind === 'runner-ready') return getDocker().verifyRunner();
    if (kind === 'verify-stage') return verifyStage(data);
    if (kind === 'preflight') {
      await getMaintenance()({ phase: 'initialize', fixtureId: context.fixtureId ?? context.identities.fixtureId });
      await getDocker().startServices(['runner']);
      await getDocker().verifyRunner();
      return { version: 'concord-preflight-v1', runner: true };
    }
    if (kind === 'start-application') {
      await getMaintenance()({ phase: 'normal', fixtureId: context.fixtureId ?? context.identities.fixtureId });
      return { started: true, services: ['api', 'web', 'worker'] };
    }
    if (kind === 'service-configuration') return { version: 'concord-service-configuration-v1', installationId: context.installationId, endpoint: context.plan.deployment.docker.endpoint };
    if (kind === 'live-observation') {
      const nonce = data.nonce ?? randomUUID();
      const observation = await liveAssessment(nonce);
      await freshQuiescence(observation);
      const assessment = await runtime({ action: 'assess', nonce });
      return { observation, assessment };
    }
    throw Error(`operator_request_unknown:${kind}`);
  };
}
