"""Fixed root bootstrap installed in the supplied, hash-approved Fedora image.

Only this bootstrap owns the host/guest authorization channel. Application Node
always runs as the preinstalled operator; mutators use the existing native helper.
"""
import base64
import fcntl
import hashlib
import json
import os
import pwd
import stat
import struct
import subprocess
import sys
import selectors
import signal
import time
import uuid

ROOT = '/var/lib/concord-qualification'
FIRMWARE = '/sys/firmware/qemu_fw_cfg/by_name/opt/concord/'
LIMIT = 16 * 1024 * 1024


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def read(path, limit=LIMIT):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        with os.fdopen(os.dup(fd), 'rb') as file:
            data = file.read(limit + 1)
        if len(data) > limit:
            raise ValueError('qualification_input_unbounded')
        return data
    finally:
        os.close(fd)


def publish(name, data, mode=0o600):
    fd = os.open(ROOT + '/' + name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        with os.fdopen(os.dup(fd), 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
    finally:
        os.close(fd)
    directory = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    os.fsync(directory)
    os.close(directory)


def install_bundle(launch, bundle, operator):
    if bundle['version'] != 'concord-qualification-bundle-v1':
        raise ValueError('qualification_bundle_version')
    source = bundle['source']
    manifest = [x for x in source['manifest'] if x['path'] != 'scripts/concord-setup/qualified-fedora.json']
    if source['dirty'] or digest(manifest) != launch['sourceHash']:
        raise ValueError('qualification_source_changed')
    entries = {x['path']: x for x in source['manifest']}
    if len(entries) != len(bundle['files']):
        raise ValueError('qualification_bundle_entries')
    os.mkdir(ROOT + '/source', 0o755)
    for row in bundle['files']:
        parts = row['path'].split('/')
        if any(p in ('', '.', '..') for p in parts) or row['path'] not in entries:
            raise ValueError('qualification_source_path')
        data = base64.b64decode(row['bytes'], validate=True)
        entry = entries.pop(row['path'])
        if len(data) != entry['bytes'] or hashlib.sha256(data).hexdigest() != entry['sha256'] or row['mode'] != entry['mode'] or row['mode'] & ~0o755:
            raise ValueError('qualification_source_entry')
        path = ROOT + '/source/' + row['path']
        os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, row['mode'])
        with os.fdopen(fd, 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
            os.fchmod(file.fileno(), row['mode'])
            os.fchown(file.fileno(), operator.pw_uid, operator.pw_gid)
    if entries:
        raise ValueError('qualification_source_missing')
    # Parents stay root-owned during copying, so the operator cannot replace them.
    for path, directories, _ in os.walk(ROOT + '/source', topdown=False):
        os.chown(path, operator.pw_uid, operator.pw_gid)
    helper = base64.b64decode(bundle['helper'], validate=True)
    if hashlib.sha256(helper).hexdigest() != launch['helperDigest'] or len(helper) > 33554432:
        raise ValueError('qualification_helper_changed')
    publish('helper', helper, 0o755)
    source['root'] = ROOT + '/source'
    source['helperDigest'] = launch['helperDigest']
    publish('source.json', canonical(source), 0o644)
    return source


def execute(argv, data, operator=None, pass_fds=(), *, timeout=7200, output_limit=LIMIT, operation='query'):
    env = {'PATH': '/usr/bin:/usr/sbin', 'LANG': 'C', 'LC_ALL': 'C',
           'CONCORD_OPERATOR_UID': str(OPERATOR.pw_uid), 'CONCORD_OPERATOR_GID': str(OPERATOR.pw_gid)}
    kwargs = {}
    if operator:
        env['HOME'] = operator.pw_dir
        kwargs = {'user': operator.pw_uid, 'group': operator.pw_gid,
                  'extra_groups': os.getgrouplist(operator.pw_name, operator.pw_gid)}
    started = time.monotonic_ns()
    invocation_id = uuid.uuid4().hex
    current = {'id': invocation_id, 'startedNs': str(started), 'operation': operation}
    if 'GUEST' in globals():
        publish('invocation-' + invocation_id, canonical(current))
        os.replace(ROOT + '/invocation-' + invocation_id, ROOT + '/current-invocation.json')
        if operation == 'interrupt':
            publish('interrupt-once.json', canonical({'invocationId': invocation_id}))
    streams = {'stdout': bytearray(), 'stderr': bytearray()}
    truncated = {'stdout': False, 'stderr': False}
    reason, child, exit_code = None, None, None
    selector = selectors.DefaultSelector()
    try:
        child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 cwd='/', env=env, pass_fds=pass_fds, start_new_session=True, **kwargs)
        for file, name in ((child.stdout, 'stdout'), (child.stderr, 'stderr')):
            os.set_blocking(file.fileno(), False)
            selector.register(file, selectors.EVENT_READ, name)
        os.set_blocking(child.stdin.fileno(), False)
        if data:
            selector.register(child.stdin, selectors.EVENT_WRITE, 'stdin')
        else:
            child.stdin.close()
        position = 0
        deadline = time.monotonic() + timeout
        while selector.get_map():
            if time.monotonic() >= deadline:
                reason = 'timeout'
                break
            for key, _ in selector.select(min(0.05, max(0, deadline-time.monotonic()))):
                if key.data == 'stdin':
                    try:
                        position += os.write(key.fd, data[position:position+65536])
                    except BrokenPipeError:
                        position = len(data)
                    if position == len(data):
                        selector.unregister(key.fileobj)
                        key.fileobj.close()
                    continue
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                    key.fileobj.close()
                    continue
                room = output_limit - len(streams[key.data])
                streams[key.data].extend(chunk[:room])
                if len(chunk) > room:
                    truncated[key.data] = True
                    reason = 'output_limit'
                    break
            if reason:
                break
        if not reason:
            try:
                exit_code = child.wait(timeout=max(0.001, deadline-time.monotonic()))
            except subprocess.TimeoutExpired:
                reason = 'timeout'
    except Exception:
        reason = 'spawn_error' if child is None else 'channel_error'
    finally:
        if child is not None:
            if reason:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            try:
                exit_code = child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                reason = 'reap_timeout'
            for file in (child.stdin, child.stdout, child.stderr):
                file.close()
        selector.close()
        records = {name: {'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest(),
                          'base64': base64.b64encode(content).decode(), 'limitBytes': output_limit,
                          'truncated': truncated[name]} for name, content in streams.items()}
        if operation == 'interrupt' and exit_code == 3 and reason is None:
            try:
                observed = json.loads(read(ROOT + '/interruption-observed.json'))
                if observed['invocationId'] == invocation_id and observed['phase'] == 'physical':
                    reason = 'intentional_interruption'
            except Exception:
                pass
        binding = None
        if 'GUEST' in globals():
            binding = {'sourceHash': LAUNCH['sourceHash'], 'planHash': GUEST['planHash'],
                       'inputHash': digest({k: v for k, v in GUEST['plan']['qualification'].items() if k != 'evidence'}),
                       'hostHash': digest({k: GUEST['plan']['host'][k] for k in ('machineId', 'bootId', 'kernel', 'cpus', 'memoryBytes')}), 'machineId': GUEST['plan']['host']['machineId'],
                       'bootId': read('/proc/sys/kernel/random/boot_id').decode().strip()}
        record = {'id': invocation_id, 'operation': operation, 'binding': binding,
                  'startedNs': str(started), 'endedNs': str(time.monotonic_ns()),
                  'argv': argv, 'exitCode': exit_code, 'reason': reason, **records}
        fd = os.open(ROOT + '/invocations.jsonl', os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'ab') as log:
            encoded = canonical(record) + b'\n'
            if os.fstat(log.fileno()).st_size + len(encoded) > 16*LIMIT:
                raise ValueError('qualification_invocations_unbounded')
            log.write(encoded)
            log.flush()
            os.fsync(log.fileno())
    if reason != 'intentional_interruption' and (reason or exit_code != 0):
        raise ValueError('qualification_invoked_stage_failed')
    return bytes(streams['stdout'])


def native(request, operation=None):
    helper = read(ROOT + '/helper', 33554432)
    if hashlib.sha256(helper).hexdigest() != LAUNCH['helperDigest']:
        raise ValueError('qualification_helper_changed')
    fd = os.memfd_create('concord-qualification', os.MFD_ALLOW_SEALING)
    try:
        position = 0
        while position < len(helper):
            position += os.write(fd, helper[position:])
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS, fcntl.F_SEAL_SEAL | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_GROW | fcntl.F_SEAL_WRITE)
        body = canonical(request)
        result = execute([f'/proc/self/fd/{fd}', request['plan_hash'], digest(request)], struct.pack('>I', len(body)) + body, pass_fds=(fd,), operation=operation or request['operation'])
        if operation == 'interrupt' and not result:
            return {'interrupted': True, 'observation': json.loads(read(ROOT + '/interruption-observed.json'))}
        if len(result) < 4 or struct.unpack('>I', result[:4])[0] != len(result) - 4:
            raise ValueError('qualification_native_frame')
        return json.loads(result[4:])
    finally:
        os.close(fd)


def agent(mode, data):
    return json.loads(execute(['/usr/bin/node', ROOT + '/source/scripts/concord-setup/qualification-guest-agent.mjs', mode], canonical(data), OPERATOR))


def send(value):
    CHANNEL.write(canonical(value) + b'\n')
    CHANNEL.flush()


def event(kind, **values):
    global SEQUENCE
    send({'type': kind, 'launchHash': digest(LAUNCH), 'planHash': GUEST['planHash'], 'sequence': SEQUENCE, **values})
    SEQUENCE += 1


def observe_boot():
    observation = json.loads(execute([ROOT + '/helper', '--qualification-probe', 'boot'], b'', operation='boot-observation'))
    if observation.get('verified') is not True:
        raise ValueError('qualification_boot_not_ready')
    event('stage', id='boot-observation', result=observation)
    result = native({'operation': 'verify', 'sequence': 0, 'plan_hash': GUEST['planHash'], 'level': 'ready'}, 'boot')
    if not all(result.get(k) is True for k in ('ok', 'installed', 'ready')):
        raise ValueError('qualification_boot_not_ready')
    return result


def retained_after_operator_work():
    work = json.loads(execute([ROOT + '/helper', '--qualification-work', 'create'], b'', operation='operator-work'))
    publish('work-before.json', canonical(work))
    event('stage', id='operator-work', result=work)
    interrupted = native({'operation': 'verify', 'sequence': 0, 'plan_hash': GUEST['planHash'], 'level': 'acceptance'}, 'interrupt')
    if interrupted.get('interrupted') is not True:
        raise ValueError('qualification_interruption_not_observed')
    event('stage', id='interrupt', result=interrupted)
    result = native({'operation': 'resume', 'sequence': 0, 'plan_hash': GUEST['planHash']}, 'retained')
    event('stage', id='retained', result=result)
    checked_work = json.loads(execute([ROOT + '/helper', '--qualification-work', 'verify'], b'', operation='operator-work-verify'))
    if work != checked_work:
        raise ValueError('qualification_operator_work_changed')
    event('stage', id='operator-work-verify', result=checked_work)


def collect_boot_measurements(invocations):
    current_boot = read('/proc/sys/kernel/random/boot_id').decode().strip()
    initial = json.loads(read(ROOT + '/boot-closed-' + GUEST['plan']['host']['bootId'] + '.json'))
    cutoff = max(int(r['endedNs']) for r in invocations if (r.get('binding') or {}).get('bootId') == current_boot)
    for _ in range(40):
        progress = json.loads(read(ROOT + '/boot-progress-' + current_boot + '.json'))
        if progress['failed']:
            raise ValueError('qualification_boot_measurement_failed')
        process = progress['process']
        text = read('/proc/' + str(process['pid']) + '/stat').decode()
        if os.stat('/proc/' + str(process['pid'])).st_uid != 0 or text[text.rfind(')')+2:].split()[19] != process['startTime'] or process['executableDigest'] != LAUNCH['helperDigest']:
            raise ValueError('qualification_boot_sampler_changed')
        if int(progress['endedNs']) >= cutoff:
            return [initial, progress['record']]
        time.sleep(0.05)
    raise ValueError('qualification_boot_measurement_missing')


def sentinel(create):
    name = 'concord-qualification-' + LAUNCH['runId']
    if create:
        publish('sentinel.txt', b'concord-unrelated-owned-guest-data-v1\n', 0o644)
        os.chmod(ROOT + '/sentinel.txt', 0o644)
        compose = {'services': {'sentinel': {'image': LAUNCH['inputs']['images']['postgres'],
                   'entrypoint': ['/bin/sleep', '2147483647'], 'user': '1000:1000',
                   'network_mode': 'none', 'restart': 'always', 'container_name': name,
                   'volumes': [ROOT + '/sentinel.txt:/sentinel:ro,z']}}}
        publish('sentinel.json', canonical(compose), 0o644)
        os.chmod(ROOT + '/sentinel.json', 0o644)
        execute(['/usr/bin/docker', '--host', GUEST['plan']['host']['docker']['endpoint'], 'compose',
                 '--env-file', '/dev/null', '--project-directory', ROOT, '-f', ROOT + '/sentinel.json',
                 '-p', name, 'up', '-d', '--no-build', '--pull', 'never'], b'', OPERATOR)
    inspected = json.loads(execute(['/usr/bin/docker', '--host', GUEST['plan']['host']['docker']['endpoint'],
                                   'inspect', name], b'', OPERATOR))
    if len(inspected) != 1 or not inspected[0]['State']['Running']:
        raise ValueError('qualification_unrelated_actor_stopped')
    value = {k: inspected[0][k] for k in ('Id', 'Image', 'Config', 'HostConfig', 'Mounts')}
    value['data'] = hashlib.sha256(read(ROOT + '/sentinel.txt')).hexdigest()
    if create:
        publish('sentinel-before.json', canonical(value))
    elif json.loads(read(ROOT + '/sentinel-before.json')) != value:
        raise ValueError('qualification_unrelated_state_changed')
    return {'containerId': value['Id'], 'configurationHash': digest(value), 'dataHash': value['data']}


def main():
    global LAUNCH, OPERATOR, CHANNEL, GUEST, SEQUENCE
    SEQUENCE = 0
    if os.geteuid() != 0:
        raise ValueError('qualification_bootstrap_root_required')
    LAUNCH = json.loads(read(FIRMWARE + 'launch/raw', 1048576))
    if LAUNCH['version'] != 'concord-qualification-launch-v1' or LAUNCH['definition']['network'] != 'none':
        raise ValueError('qualification_firmware_invalid')
    if read('/sys/class/block/vda/serial', 128).decode().strip() != LAUNCH['runId']:
        raise ValueError('qualification_owned_guest_disk_required')
    # A fixed firmware entry plus the sole virtio root disk is mandatory even for
    # bootstrap. The native feature helper independently checks both again.
    roots = [line.split(' - ')[1].split()[1] for line in read('/proc/self/mountinfo').decode().splitlines() if line.split()[4] == '/']
    if len(roots) != 1 or not roots[0].startswith('/dev/vda') or not roots[0][8:].isdigit() and roots[0] != '/dev/vda':
        raise ValueError('qualification_root_not_owned_disk')
    CHANNEL = open('/dev/virtio-ports/org.concord.qualification', 'r+b', buffering=0)
    OPERATOR = pwd.getpwnam('concord-qualifier')
    if OPERATOR.pw_uid == 0 or OPERATOR.pw_gid == 0:
        raise ValueError('qualification_operator_invalid')
    if not os.path.exists(ROOT):
        os.mkdir(ROOT, 0o755)
        os.chmod(ROOT, 0o755)
    info = os.lstat(ROOT)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError('qualification_root_untrusted')
    lock = os.open(ROOT + '/lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if os.path.exists(ROOT + '/guest.json'):
        GUEST = json.loads(read(ROOT + '/guest.json'))
        if not os.path.exists(ROOT + '/reboot-intent.json'):
            raise ValueError('qualification_interrupted_retained')
        state = json.loads(read(ROOT + '/reboot-intent.json'))
        if state['bootId'] == read('/proc/sys/kernel/random/boot_id').decode().strip():
            raise ValueError('qualification_reboot_not_observed')
        SEQUENCE = state['sequence']
        event('stage', id='boot', result=observe_boot())
        result = native({'operation': 'resume', 'sequence': 0, 'plan_hash': GUEST['planHash']}, 'post-boot-resume')
        event('stage', id='post-boot-resume', result=result)
        for probe in ('mount-loss', 'socket-loss'):
            observed = json.loads(execute([ROOT + '/helper', '--qualification-probe', probe], b'', operation=probe))
            if observed.get('verified') is not True:
                raise ValueError('qualification_probe_failed')
            status = native({'operation': 'status', 'sequence': 0, 'plan_hash': GUEST['planHash']})
            emergency = status.get('state', {}).get('emergency')
            request = {'operation': 'resume', 'sequence': 0, 'plan_hash': GUEST['planHash']}
            if emergency and emergency.get('active'):
                request['stop_generation'] = emergency['generation']
            event('stage', id=probe, result=observed)
            restored = native(request, probe + '-resume')
            if restored.get('ok') is not True:
                raise ValueError('qualification_probe_restore_failed')
            event('stage', id=probe + '-resume', result=restored)
        retained_after_operator_work()
        unrelated = sentinel(False)
        event('stage', id='unrelated-state', result=unrelated)
        events = [json.loads(line) for line in read(ROOT + '/events.jsonl').splitlines()]
        invocations = [json.loads(line) for line in read(ROOT + '/invocations.jsonl').splitlines()]
        before = json.loads(read(ROOT + '/sentinel-before.json'))
        sentinel_before = {'containerId': before['Id'], 'configurationHash': digest(before), 'dataHash': before['data']}
        try:
            boot_measurements = collect_boot_measurements(invocations)
        except (OSError, ValueError, KeyError):
            boot_measurements = None
        event('result', qualified=False, status='executed-awaiting-review' if boot_measurements else 'executed-unqualified', blockers=[] if boot_measurements else ['qualification_boot_measurement_missing'], bootMeasurements=boot_measurements, nativeEvents=events, invocations=invocations, sentinel={'before': sentinel_before, 'after': unrelated},
              bootId=read('/proc/sys/kernel/random/boot_id').decode().strip())
        publish('completed.json', canonical({'planHash': GUEST['planHash']}))
        return
    data = read(FIRMWARE + 'bundle/raw', 128 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != LAUNCH['bundleDigest']:
        raise ValueError('qualification_bundle_digest')
    with os.scandir('/var/lib/concord/app-data/artifacts') as artifacts:
        if next(artifacts, None) is not None:
            raise ValueError('qualification_artifact_directory_not_empty')
    source = install_bundle(LAUNCH, json.loads(data), OPERATOR)
    prepared = agent('prepare', {'source': source, 'inputs': LAUNCH['inputs']})
    inspection = native({'operation': 'inspect', 'sequence': 0, 'plan_hash': prepared['planHash'], 'plan': prepared['plan']})
    GUEST = agent('finalize', {'prepared': prepared, 'inspection': inspection, 'source': source, 'inputs': LAUNCH['inputs']})
    send({'type': 'plan', 'launchHash': digest(LAUNCH), 'guest': GUEST})
    answer = CHANNEL.readline(4097)
    expected = {'type': 'execute', 'launchHash': digest(LAUNCH), 'planHash': GUEST['planHash']}
    if len(answer) > 4096 or json.loads(answer) != expected:
        raise ValueError('qualification_execution_not_approved')
    publish('authority.json', canonical({'version': 'concord-qualification-authority-v1', 'launchHash': digest(LAUNCH),
                                        'planHash': GUEST['planHash'], 'sourceHash': LAUNCH['sourceHash'],
                                        'machineId': GUEST['plan']['host']['machineId']}))
    publish('guest.json', canonical(GUEST))
    sentinel(True)
    result = native({'operation': 'apply', 'sequence': 0, 'plan_hash': GUEST['planHash'], 'plan': GUEST['plan']})
    if result.get('ok') is not True or result.get('physical_acceptance_passed') is not True:
        raise ValueError('qualification_apply_not_verified')
    event('stage', id='apply', result=result)
    publish('reboot-intent.json', canonical({'bootId': read('/proc/sys/kernel/random/boot_id').decode().strip(), 'sequence': SEQUENCE}))
    execute(['/usr/bin/systemctl', 'reboot'], b'')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        if 'CHANNEL' in globals():
            import re
            reason = str(error) if re.fullmatch('[a-z_]+', str(error)) else type(error).__name__
            observations = {}
            for name in ('events', 'invocations'):
                try:
                    observations[name] = [json.loads(line) for line in read(ROOT + '/' + name + '.jsonl').splitlines()]
                except Exception:
                    observations[name] = None
            if 'GUEST' in globals():
                event('failed', qualified=False, reason=reason, observations=observations)
            else:
                send({'type': 'failed', 'launchHash': digest(LAUNCH), 'qualified': False, 'reason': reason, 'observations': observations})
        sys.stderr.write('concord_qualification_failed_retained\n')
        sys.exit(3)
