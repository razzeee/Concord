import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { archiveIdentity as verifyArchive } from './images.mjs';
import { containerConfiguration } from './pilot-service.mjs';
import {assertEmergencyOpen,guardedStart} from './emergency-gate.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const imageReference = value => typeof value === 'string' && /^[-a-z0-9./:_]+@sha256:[a-f0-9]{64}$/.test(value);
const absolute = value => typeof value === 'string' && /^\/(?:[^/.][^/]*\/?)*$/.test(value) && !value.split('/').slice(1).some(part => part === '.' || part === '..');
const containerId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function checkSession(input) {
  if (!input || !input.endpoint?.startsWith('unix:///') || !/^[-a-z0-9_.]+$/.test(input.project ?? '') || !uuid(input.installationId)) throw Error('docker_session_identity_invalid');
  if (!absolute(input.snapshotRoot) || !absolute(input.deploymentDir)) throw Error('docker_session_path_invalid');
  if (input.context !== undefined && !/^[a-zA-Z0-9_.-]+$/.test(input.context)) throw Error('docker_context_invalid');
  return input;
}

function collectRunner(dependencies, config) {
  if (dependencies.run) return (args, options) => dependencies.run(args, options);
  return (args, options = {}) => new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/docker', args, { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C', DOCKER_CONFIG: config }, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeout ?? 120_000);
    child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > 8 * 1024 * 1024) child.kill('SIGKILL'); else chunks.push(chunk); });
    child.once('error', () => { clearTimeout(timer); reject(Error('docker_session_failed')); });
    child.once('close', code => { clearTimeout(timer); if (code !== 0 || bytes > 8 * 1024 * 1024) reject(Error('docker_session_failed')); else resolve(Buffer.concat(chunks).toString('utf8')); });
    child.stdin.end(options.input);
  });
}

function collectInteractive(dependencies, config, args, initialInput, onLine, timeout) {
  if (dependencies.runInteractive) return dependencies.runInteractive(args, { input: initialInput, onLine, timeout });
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/docker', args, { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C', DOCKER_CONFIG: config }, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '', bytes = 0, chain = Promise.resolve(), settled = false;
    const result = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout ?? 30 * 60 * 1000);
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) { child.kill('SIGKILL'); return; }
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
      chain = chain.then(async () => {
        for (const line of lines) {
          if (!line) continue;
          const parsed = JSON.parse(line);
          result.push(parsed);
          await onLine(parsed, child.stdin);
        }
      }).catch(() => { child.kill('SIGKILL'); finish(Error('docker_interactive_callback_failed')); });
    });
    child.once('error', () => finish(Error('docker_session_failed')));
    child.once('close', code => void chain.then(async () => {
      if (buffer.trim()) { const parsed = JSON.parse(buffer); result.push(parsed); await onLine(parsed, child.stdin); }
      if (code !== 0) finish(Error('docker_interactive_failed')); else finish(null, result);
    }).catch(() => finish(Error('docker_interactive_callback_failed'))));
    if (initialInput !== undefined) child.stdin.write(initialInput);
  });
}

function composeArguments(input, profiles = [], files = []) {
  return ['--host', input.endpoint, 'compose', ...profiles.flatMap(profile => ['--profile', profile]), '--project-name', input.project, '--env-file', `${input.deploymentDir}/pilot.env`, '--project-directory', input.snapshotRoot, '-f', `${input.snapshotRoot}/compose.yaml`, '-f', `${input.snapshotRoot}/compose.runner-rootless.yaml`, '-f', `${input.deploymentDir}/pilot.override.yaml`, ...files.flatMap(file => ['-f', file])];
}

function ownedContainer(row, input) {
  const labels = row?.Config?.Labels ?? {};
  return containerId(row?.Id) && labels['com.docker.compose.project'] === input.project && labels['concord.installation'] === input.installationId && !row.HostConfig?.Privileged && row.HostConfig?.RestartPolicy?.Name === 'no';
}

export function createDockerSession(rawInput, dependencies = {}) {
  const input = checkSession(rawInput);
  const config = dependencies.dockerConfig ?? `${input.deploymentDir}/docker-client`;
  const run = collectRunner(dependencies, config);
  const call = async (args, options) => {
    if (input.daemonId) {
      const observed = JSON.parse(await run(['--host', input.endpoint, 'info', '--format', '{{json .}}']));
      if (observed.ID !== input.daemonId || observed.SecurityOptions?.some(value => String(value).includes('rootless'))) throw Error('docker_daemon_identity_changed');
    }
    return String(await run(args, options) ?? '');
  };
  const json = async (args, options) => JSON.parse(await call(args, options));
  let overrideFiles = [];
  const emergency=dependencies.emergency??(generation=>assertEmergencyOpen(`${input.deploymentDir}/maintenance/emergency`,input.installationId,generation));
  const compose = (args, options = {}, profiles = []) => call([...composeArguments(input, profiles, overrideFiles), ...args], options);
  const inspectOneShot = async name => {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(name)) throw Error('docker_oneshot_name_invalid');
    const rows = await json(['--host', input.endpoint, 'container', 'inspect', name]);
    if (!Array.isArray(rows) || rows.length !== 1 || !ownedContainer(rows[0], input)) throw Error('docker_oneshot_ownership_invalid');
    const row = rows[0];
    if (row.State?.Running || row.State?.Pid !== 0 || row.HostConfig?.RestartPolicy?.Name !== 'no' || row.HostConfig?.AutoRemove) throw Error('docker_oneshot_exit_unverified');
    return { id: row.Id, image: row.Image, user: row.Config?.User, service: row.Config?.Labels?.['com.docker.compose.service'], project: row.Config?.Labels?.['com.docker.compose.project'], installationId: row.Config?.Labels?.['concord.installation'], mounts: (row.Mounts ?? []).map(mount => ({ source: mount.Source, destination: mount.Destination, rw: mount.RW })).sort((a, b) => `${a.destination}${a.source}`.localeCompare(`${b.destination}${b.source}`)), exitCode: row.State?.ExitCode, status: row.State?.Status };
  };
  const oneShotName = service => `concord-${input.project}-${input.installationId.slice(0, 8)}-${service}-${randomUUID().slice(0, 8)}`;
  const recoverOneShot = async (name, inputDigest) => {
    if (!/^[a-z0-9-]+$/.test(name) || !/^[a-f0-9]{64}$/.test(inputDigest ?? '')) throw Error('docker_oneshot_binding_invalid');
    const ids = (await call(['--host', input.endpoint, 'container', 'ls', '--all', '--no-trunc', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])).trim().split('\n').filter(Boolean);
    if (!ids.length) return null;
    if (ids.length !== 1 || !containerId(ids[0])) throw Error('docker_oneshot_identity_changed');
    const rows = await json(['--host', input.endpoint, 'container', 'inspect', ids[0]]);
    const row = rows?.length === 1 && rows[0];
    if (!row || !ownedContainer(row, input) || row.Config.Labels['concord.task.input'] !== inputDigest || row.HostConfig.AutoRemove) throw Error('docker_oneshot_identity_changed');
    if (row.State.Running || row.State.Pid !== 0) throw Error('docker_oneshot_still_running');
    if (row.State.Status === 'created') throw Error('docker_oneshot_creation_pending');
    const receipt = await inspectOneShot(ids[0]);
    if (receipt.exitCode !== 0) throw Error('docker_oneshot_failed');
    return { receipt, output: await call(['--host', input.endpoint, 'container', 'logs', ids[0]]) };
  };
  const normalizeMount = mount => {
    if (typeof mount === 'string') return { source: mount, destination: `/run/concord/${mount.split('/').pop()}`, readOnly: true };
    if (!mount || !absolute(mount.source) || !absolute(mount.destination) || typeof mount.readOnly !== 'boolean') throw Error('docker_mount_invalid');
    return mount;
  };
  const session = {
    input,
    async resumeTransport() { overrideFiles = [`${input.deploymentDir}/acceptance-transport.yaml`]; },
    async recreateTransport() {
      const generation=await emergency();
      if(!dependencies.beginReplacement||!dependencies.finishReplacement)throw Error('replacement_journal_required');
      const rows=await this.inspect(await this.listOwned());
      for(const service of ['worker','command-transport']) {
        const selected=rows.filter(row=>row.Config.Labels['com.docker.compose.service']===service);
        if(selected.length!==1||selected[0].State.Running||selected[0].State.Pid!==0)throw Error('docker_transport_not_drained');
      }
      const intent=await dependencies.beginReplacement();
      await emergency(generation);
      await compose(['create','--force-recreate','--no-build','--pull','never','--no-deps','worker','command-transport'],{},['acceptance']);
      const after=await this.inspect(await this.listOwned());
      if(after.filter(row=>['worker','command-transport'].includes(row.Config.Labels['com.docker.compose.service'])).some(row=>row.State.Running||row.State.Pid!==0))throw Error('docker_transport_started_early');
      await dependencies.finishReplacement(intent.key);
      await emergency(generation);
    },
    async configureTransport() { await this.resumeTransport(); await this.recreateTransport(); },
    async restoreTransport() { overrideFiles = []; await this.recreateTransport(); },
    async startTransport() {
      if (overrideFiles.length) await this.startServices(['command-transport'], ['acceptance']);
    },
    async info() {
      const value = await json(['--host', input.endpoint, 'info', '--format', '{{json .}}']);
      if (!value.ID || value.SecurityOptions?.some(value => String(value).includes('rootless'))) throw Error('docker_daemon_identity_invalid');
      return value;
    },
    async serviceConfiguration(sourceHash) {
      if (!/^[a-f0-9]{64}$/.test(sourceHash)) throw Error('docker_source_identity_invalid');
      const info = await this.info();
      const rows = await this.inspect(await this.listOwned());
      if (rows.some(row => !['postgres', 'minio', 'forgejo', 'api', 'worker', 'runner', 'web', 'command-transport'].includes(row.Config.Labels['com.docker.compose.service']))) throw Error('docker_unreclaimed_oneshot');
      return { version: 'concord-service-control-v1', endpoint: input.endpoint, daemonId: info.ID, sourceHash, installationId: input.installationId, containers: rows.map(row => ({ id: row.Id, image: row.Image, user: row.Config.User, service: row.Config.Labels['com.docker.compose.service'], configurationHash: containerConfiguration(row) })) };
    },
    async listOwned() {
      const ids = (await call(['--host', input.endpoint, 'container', 'ls', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${input.project}`, '--format', '{{.ID}}'])).trim().split('\n').filter(Boolean);
      if (ids.some(id => !containerId(id))) throw Error('docker_container_id_invalid');
      return ids.sort();
    },
    async inspect(ids) {
      const list = Array.isArray(ids) ? ids : [ids];
      if (!list.length || list.some(id => !containerId(id))) throw Error('docker_container_id_invalid');
      const rows = await json(['--host', input.endpoint, 'container', 'inspect', ...list]);
      if (!Array.isArray(rows) || rows.length !== list.length || rows.some(row => !list.includes(row.Id) || !ownedContainer(row, input))) throw Error('docker_container_ownership_changed');
      return rows;
    },
    async serviceContainer(service) {
      if (!/^[a-z][a-z0-9-]*$/.test(service)) throw Error('docker_service_invalid');
      const rows = await this.inspect(await this.listOwned());
      const matches = rows.filter(row => row.Config.Labels['com.docker.compose.service'] === service);
      if (matches.length !== 1) throw Error('docker_service_identity_invalid');
      return matches[0];
    },
    async createInfrastructure() {
      await this.assertProjectOwnership();
      await compose(['create', '--no-recreate', '--no-build', '--pull', 'never', '--no-deps', 'postgres', 'minio', 'forgejo']);
      const rows = await this.inspect(await this.listOwned());
      const services = rows.filter(row => ['postgres', 'minio', 'forgejo'].includes(row.Config.Labels['com.docker.compose.service']));
      if (services.length !== 3 || new Set(services.map(row => row.Config.Labels['com.docker.compose.service'])).size !== 3) throw Error('docker_infrastructure_ownership_invalid');
      const volumes = await Promise.all(['postgres-data', 'minio-data', 'forgejo-data'].map(async name => {
        const rows = await json(['--host', input.endpoint, 'volume', 'inspect', `${input.project}_${name}`]);
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Name !== `${input.project}_${name}` || rows[0].Labels?.['concord.installation'] !== input.installationId) throw Error('docker_volume_ownership_invalid');
        return { name, id: rows[0].Name, driver: rows[0].Driver, mountpoint: rows[0].Mountpoint, labels: rows[0].Labels };
      }));
      const networks = await json(['--host', input.endpoint, 'network', 'inspect', `${input.project}_default`]);
      if (!Array.isArray(networks) || networks.length !== 1 || networks[0].Name !== `${input.project}_default` || networks[0].Labels?.['com.docker.compose.project'] !== input.project) throw Error('docker_network_ownership_invalid');
      return { containers: services.map(row => ({ id: row.Id, service: row.Config.Labels['com.docker.compose.service'], image: row.Image })), volumes, network: { name: networks[0].Name, id: networks[0].Id, driver: networks[0].Driver } };
    },
    async startInfrastructure() {
      const roles=['postgres','minio','forgejo'];await this.startServices(roles);
      for(let attempt=0;attempt<240;attempt++) {
        await emergency();const rows=await this.inspect(await this.listOwned());
        if(rows.filter(row=>roles.includes(row.Config.Labels['com.docker.compose.service'])).every(row=>row.State.Running&&row.State.Health?.Status==='healthy'))return rows;
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      throw Error('docker_infrastructure_not_ready');
    },
    async startServices(services, profiles = []) {
      if (!Array.isArray(services) || !services.length || services.some(service => !/^[a-z][a-z0-9-]*$/.test(service))) throw Error('docker_service_invalid');
      await this.assertProjectOwnership();
      const before=await this.inspect(await this.listOwned());
      const selected=before.filter(row=>services.includes(row.Config.Labels['com.docker.compose.service'])&&row.Config.Labels['com.docker.compose.oneoff']!=='True');
      if(selected.length!==services.length)throw Error('docker_start_identity_missing');
      const ids=selected.map(row=>row.Id);
      await guardedStart(emergency,()=>call(['--host',input.endpoint,'container','start',...ids]),async()=>{await call(['--host',input.endpoint,'container','stop','--time','30',...ids]);});
      return this.inspect(await this.listOwned());
    },
    async stopServices(services) {
      if (!Array.isArray(services) || services.some(service => !['api', 'worker', 'runner', 'web', 'command-transport'].includes(service))) throw Error('docker_service_invalid');
      const rows = await this.inspect(await this.listOwned());
      const selected = rows.filter(row => services.includes(row.Config.Labels['com.docker.compose.service']) && row.Config.Labels['com.docker.compose.oneoff'] !== 'True');
      if (new Set(selected.map(row => row.Config.Labels['com.docker.compose.service'])).size !== services.length) throw Error('docker_service_identity_invalid');
      const running = selected.filter(row => row.State.Running).map(row => row.Id);
      if (running.length) await call(['--host', input.endpoint, 'container', 'stop', '--time', '30', ...running]);
      const stopped = await this.inspect(selected.map(row => row.Id));
      if (stopped.some(row => row.State.Running || row.State.Pid !== 0 || !Number.isFinite(Date.parse(row.State.FinishedAt)))) throw Error('docker_writers_not_stopped');
      return stopped.map(row => ({ id: row.Id, service: row.Config.Labels['com.docker.compose.service'], pid: row.State.Pid, running: row.State.Running, finishedAt: row.State.FinishedAt }));
    },
    async createApplication() {
      await this.assertProjectOwnership();
      await compose(['create', '--no-recreate', '--no-build', '--pull', 'never', '--no-deps', 'api', 'worker', 'runner', 'web', 'command-transport'], {}, ['acceptance']);
      const rows = await this.inspect(await this.listOwned());
      const services = new Set(rows.map(row => row.Config.Labels['com.docker.compose.service']));
      if (!['api', 'worker', 'runner', 'web'].every(service => services.has(service))) throw Error('docker_application_ownership_invalid');
      return rows;
    },
    async runService(service, args = [], inputData, options = {}) {
      return (await this.runServiceReceipt(service, args, inputData, options)).output;
    },
    async runServiceReceipt(service, args = [], inputData, options = {}) {
      await emergency();
      if (!['pilot-tool', 'runner'].includes(service) || args.some(arg => typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg))) throw Error('docker_oneshot_invalid');
      const name = options.name ?? oneShotName(service);
      if (options.inputDigest) {
        const previous = await recoverOneShot(name, options.inputDigest);
        if (previous) return previous;
      }
      const user = options.user ?? (service === 'runner' ? `${input.serviceUid ?? 1000}:${input.serviceGid ?? 1000}` : '1000:1000');
      if (!/^[1-9][0-9]*:[1-9][0-9]*$/.test(user)) throw Error('docker_oneshot_user_invalid');
      const output = await compose(['run', '--name', name, ...(options.inputDigest ? ['--label', `concord.task.input=${options.inputDigest}`] : []), '--no-build', '--pull', 'never', '--no-deps', '--user', user, service, ...args], { ...options, input: inputData }, service === 'pilot-tool' ? ['bootstrap'] : []);
      const receipt = await inspectOneShot(name);
      if (receipt.exitCode !== 0) throw Error('docker_oneshot_failed');
      return { output, receipt };
    },
    async runInteractive(service, args = [], inputData, onLine, options = {}) {
      return (await this.runInteractiveReceipt(service, args, inputData, onLine, options)).events;
    },
    async runInteractiveReceipt(service, args = [], inputData, onLine, options = {}) {
      await emergency();
      if (!['runner', 'runtime-tool'].includes(service) || args.some(arg => typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg))) throw Error('docker_interactive_invalid');
      const name = options.name ?? oneShotName(service);
      if (options.inputDigest) {
        const previous = await recoverOneShot(name, options.inputDigest);
        if (previous) return { receipt: previous.receipt, events: previous.output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(event => event.event === 'result') };
      }
      const user = options.user ?? `${input.serviceUid ?? 1000}:${input.serviceGid ?? 1000}`;
      if (!/^[1-9][0-9]*:[1-9][0-9]*$/.test(user)) throw Error('docker_interactive_user_invalid');
      const events = await collectInteractive(dependencies, config, [...composeArguments(input, service === 'runtime-tool' ? ['bootstrap'] : []), 'run', '--name', name, ...(options.inputDigest ? ['--label', `concord.task.input=${options.inputDigest}`] : []), '--no-build', '--pull', 'never', '--no-deps', '--user', user, '--entrypoint', 'node', service, ...args], inputData, onLine, options.timeout);
      const receipt = await inspectOneShot(name);
      if (receipt.exitCode !== 0) throw Error('docker_interactive_failed');
      return { events, receipt };
    },
    async execService(service, args, options = {}) {
      if (service !== 'forgejo' || !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg))) throw Error('docker_exec_invalid');
      const row = await this.serviceContainer(service);
      return call(['--host', input.endpoint, 'container', 'exec', '--interactive', '--user', row.Config.User, row.Id, '/usr/local/bin/forgejo', '--config', '/run/concord/app.ini', ...args], options);
    },
    async runTool(image, args, inputData, mounts = []) {
      const result = await this.runToolReceipt(image, args, inputData, mounts);
      await this.removeOneShot(result.receipt.id);
      return result.output;
    },
    async runToolReceipt(image, args, inputData, mounts = []) {
      await emergency();
      if (!imageReference(image) || !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg)) || !Array.isArray(mounts)) throw Error('docker_tool_invalid');
      const name = oneShotName('tool');
      const mountArgs = mounts.map(normalizeMount).flatMap(mount => ['--mount', `type=bind,src=${mount.source},dst=${mount.destination}${mount.readOnly ? ',readonly' : ''}`]);
      const output = await call(['--host', input.endpoint, 'run', '--name', name, '--restart', 'no', '--log-driver', 'none', '--interactive', '--pull', 'never', '--network', `${input.project}_default`, '--user', `${process.getuid()}:${process.getgid()}`, '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL', '--label', `concord.installation=${input.installationId}`, '--label', `com.docker.compose.project=${input.project}`, ...mountArgs, image, ...args], { input: inputData, timeout: 120_000 });
      const receipt = await inspectOneShot(name);
      if (receipt.exitCode !== 0) throw Error('docker_tool_failed');
      return { output, receipt };
    },
    async removeOneShot(id) {
      if (!containerId(id)) throw Error('docker_container_id_invalid');
      const present = (await call(['--host', input.endpoint, 'container', 'ls', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.ID}}'])).trim().split('\n').filter(Boolean);
      if (!present.length) return;
      if (present.length !== 1 || present[0] !== id) throw Error('docker_oneshot_identity_changed');
      const row = (await this.inspect([id]))[0];
      if (row.State.Running || row.State.Pid !== 0) throw Error('docker_oneshot_still_running');
      await call(['--host', input.endpoint, 'container', 'rm', id]);
    },
    async loadArchive(path, expected) {
      if (!absolute(path)) throw Error('docker_archive_path_invalid');
      const identity = await (dependencies.archiveIdentity ?? verifyArchive)(path, { rootOwned: true });
      if (expected && (identity.sha256 !== expected.sha256 || identity.bytes !== expected.bytes)) throw Error('docker_archive_changed');
      const output = await call(['--host', input.endpoint, 'load', '--input', path]);
      if (/error|failed/i.test(output)) throw Error('docker_archive_load_failed');
      return { ...identity, output: output.replace(/[\r\n]+/g, ' ').trim() };
    },
    async pullQualifiedImage(reference, role) {
      if (!imageReference(reference)) throw Error('docker_image_reference_invalid');
      if(!['postgres','minio','forgejo','mc'].includes(role)||!dependencies.reserve||!dependencies.complete)throw Error('docker_space_reservation_required');
      await dependencies.reserve(`docker-pull:${role}`);
      await call(['--host', input.endpoint, 'image', 'pull', reference], { timeout: 900000 });
      const rows = await json(['--host', input.endpoint, 'image', 'inspect', reference]);
      if (!Array.isArray(rows) || rows.length !== 1 || !digest(rows[0].Id) || !(rows[0].RepoDigests ?? []).some(value => value.endsWith(`@${reference.split('@')[1]}`))) throw Error('docker_upstream_digest_unverified');
      await dependencies.complete(`docker-pull:${role}`);
      return { reference, id: rows[0].Id };
    },
    async loadArchives(images) {
      if (!images || typeof images !== 'object') throw Error('docker_images_invalid');
      const loaded = {};
      for (const [service, image] of Object.entries(images)) {
          if (!['api', 'worker', 'runner', 'web', 'command', 'browser'].includes(service) || !image?.archive?.path || image.id !== undefined && !digest(image.id)) throw Error('docker_image_receipt_invalid');
         if (service === 'command') {
           if (!imageReference(image.reference)) throw Error('docker_command_image_digest_unqualified');
           continue;
         }
        if(!dependencies.reserve||!dependencies.complete)throw Error('docker_space_reservation_required');
        await dependencies.reserve(`docker-load:${service}`);
        const archive = await this.loadArchive(image.archive.path, image.archive);
         const rows = await json(['--host', input.endpoint, 'image', 'inspect', image.id ?? image.name]);
         if (!Array.isArray(rows) || rows.length !== 1 || image.id && rows[0].Id !== image.id) throw Error('docker_image_id_changed');
         const reference = image.reference ?? rows[0].Id;
         if (!digest(reference) && !imageReference(reference)) throw Error('docker_image_reference_invalid');
          loaded[service] = { id: rows[0].Id, reference, archive };
          await dependencies.complete(`docker-load:${service}`);
      }
      return loaded;
    },
    async verifyReady(configuration = {}) {
      if (configuration.endpoint && configuration.endpoint !== input.endpoint || configuration.installationId && configuration.installationId !== input.installationId) throw Error('docker_service_binding_invalid');
      const rows = await this.inspect(await this.listOwned());
      const services = new Set(rows.filter(row => ['api', 'worker', 'runner', 'web'].includes(row.Config.Labels['com.docker.compose.service'])).map(row => row.Config.Labels['com.docker.compose.service']));
      if (!['api', 'worker', 'runner', 'web'].every(service => services.has(service))) return { ready: false, reason: 'services_missing' };
      if (rows.some(row => ['api', 'worker', 'runner', 'web'].includes(row.Config.Labels['com.docker.compose.service']) && (!row.State.Running || row.State.Health?.Status !== 'healthy'))) return { ready: false, reason: 'services_unhealthy' };
      return { ready: true, services: [...services].sort() };
    },
    async verifyRunner() {
      const deadline = Date.now() + 620000;
      while (Date.now() < deadline) {
        const row = await this.serviceContainer('runner');
        if (row.State.Running) {
          try {
            const result = await json(['--host', input.endpoint, 'container', 'exec', '--user', row.Config.User, row.Id, 'node', 'scripts/concord-setup/capabilities-health.mjs']);
            if (result.execution === true && result.reason === 'ready') return { ready: true };
          } catch { /* The runner may still be performing its readiness probes. */ }
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      throw Error('docker_runner_not_ready');
    },
    async waitReady(configuration) {
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        const result = await this.verifyReady(configuration);
        if (result.ready) return result;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      throw Error('docker_application_not_ready');
    },
    async verifyInfrastructure() {
      const rows = await this.inspect(await this.listOwned());
      const services = new Set(rows.map(row => row.Config.Labels['com.docker.compose.service']));
      if (!['postgres', 'minio', 'forgejo'].every(service => services.has(service))) throw Error('docker_infrastructure_missing');
      const volumes = await Promise.all(['postgres-data', 'minio-data', 'forgejo-data'].map(async name => {
        const found = await json(['--host', input.endpoint, 'volume', 'inspect', `${input.project}_${name}`]);
        if (!Array.isArray(found) || found.length !== 1 || found[0].Labels?.['concord.installation'] !== input.installationId) throw Error('docker_volume_ownership_invalid');
        return name;
      }));
      const networks = await json(['--host', input.endpoint, 'network', 'inspect', `${input.project}_default`]);
      if (!Array.isArray(networks) || networks.length !== 1 || networks[0].Labels?.['com.docker.compose.project'] !== input.project) throw Error('docker_network_ownership_invalid');
      return { verified: true, services: ['forgejo', 'minio', 'postgres'], volumes, network: networks[0].Name };
    },
    async assertProjectOwnership() {
      const ids = await this.listOwned();
      if (ids.length) await this.inspect(ids);
      const volumes = (await call(['--host', input.endpoint, 'volume', 'ls', '--format', '{{.Name}}'])).trim().split('\n');
      for (const role of ['postgres-data', 'minio-data', 'forgejo-data']) {
        const name = `${input.project}_${role}`;
        if (!volumes.includes(name)) continue;
        const rows = await json(['--host', input.endpoint, 'volume', 'inspect', name]);
        if (rows?.length !== 1 || rows[0].Name !== name || rows[0].Labels?.['concord.installation'] !== input.installationId) throw Error('docker_volume_ownership_invalid');
      }
      const name = `${input.project}_default`;
      const networks = (await call(['--host', input.endpoint, 'network', 'ls', '--format', '{{.Name}}'])).trim().split('\n');
      if (networks.includes(name)) {
        const rows = await json(['--host', input.endpoint, 'network', 'inspect', name]);
        if (rows?.length !== 1 || rows[0].Name !== name || rows[0].Labels?.['concord.installation'] !== input.installationId) throw Error('docker_network_ownership_invalid');
      }
    },
    async verifyServices(services) {
      if (!Array.isArray(services) || !services.length || services.some(service => !/^[a-z][a-z0-9-]*$/.test(service))) throw Error('docker_service_invalid');
      const rows = await this.inspect(await this.listOwned());
      const present = new Set(rows.map(row => row.Config.Labels['com.docker.compose.service']));
      if (services.some(service => !present.has(service))) throw Error('docker_service_missing');
      return { verified: true, services: [...services].sort() };
    },
    async verifyImages(receipt) {
      const expected = receipt?.loaded ?? receipt;
      if (!expected || typeof expected !== 'object') throw Error('docker_images_invalid');
      if (['api', 'worker', 'runner', 'web', 'browser'].some(role => !expected[role])) throw Error('docker_images_incomplete');
      for (const [service, image] of Object.entries(expected)) {
        if (!['api', 'worker', 'runner', 'web', 'browser'].includes(service) || !image?.id || !digest(image.id) || image.reference && !digest(image.reference) && !imageReference(image.reference)) throw Error('docker_image_receipt_invalid');
        const rows = await json(['--host', input.endpoint, 'image', 'inspect', image.id]);
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Id !== image.id) throw Error('docker_image_id_changed');
      }
      return { verified: true, services: Object.keys(expected).sort() };
    },
    composeArguments,
    raw: call,
    ownedContainer: row => ownedContainer(row, input),
  };
  return session;
}

export function validateDockerImageReference(value) { return imageReference(value); }
