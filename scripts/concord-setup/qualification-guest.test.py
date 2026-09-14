import base64
import hashlib
import importlib.util
import json
import os
import pathlib
import pwd
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('guest', pathlib.Path(__file__).with_name('qualification-guest-init.py'))
guest = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guest)


class GuestTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='concord-guest-test-')
        guest.ROOT = self.directory.name
        guest.OPERATOR = pwd.getpwuid(os.getuid())

    def tearDown(self):
        self.directory.cleanup()

    def test_invoked_output_and_failure_are_recorded(self):
        result = guest.execute([sys.executable, '-I', '-S', '-c', 'print("measured")'], b'')
        self.assertEqual(result, b'measured\n')
        with self.assertRaisesRegex(ValueError, 'qualification_invoked_stage_failed'):
            guest.execute([sys.executable, '-I', '-S', '-c', 'import sys; print("failed"); sys.exit(7)'], b'')
        records = [json.loads(line) for line in pathlib.Path(guest.ROOT, 'invocations.jsonl').read_bytes().splitlines()]
        self.assertEqual([r['exitCode'] for r in records], [0, 7])
        self.assertEqual(base64.b64decode(records[1]['stdout']['base64']), b'failed\n')
        self.assertEqual(records[0]['stdout']['sha256'], hashlib.sha256(result).hexdigest())

    def test_output_cap_terminates_and_records_child(self):
        with self.assertRaisesRegex(ValueError, 'qualification_invoked_stage_failed'):
            guest.execute([sys.executable, '-I', '-S', '-c', 'import os; os.write(1,b"x"*1000000)'], b'', output_limit=4096)
        row = json.loads(pathlib.Path(guest.ROOT, 'invocations.jsonl').read_text())
        self.assertEqual(row['reason'], 'output_limit')
        self.assertLessEqual(len(base64.b64decode(row['stdout']['base64'])), 4096)
        self.assertTrue(row['stdout']['truncated'])

    def test_timeout_and_spawn_failure_always_record_invocation(self):
        with self.assertRaisesRegex(ValueError, 'qualification_invoked_stage_failed'):
            guest.execute([sys.executable, '-I', '-S', '-c', 'import time; time.sleep(10)'], b'', timeout=0.03)
        with self.assertRaisesRegex(ValueError, 'qualification_invoked_stage_failed'):
            guest.execute(['/nonexistent/concord-test-child'], b'')
        rows = [json.loads(line) for line in pathlib.Path(guest.ROOT, 'invocations.jsonl').read_text().splitlines()]
        self.assertEqual([r['reason'] for r in rows], ['timeout', 'spawn_error'])

    def test_wrong_vm_context_cannot_create_storage(self):
        firmware = {'version': 'concord-qualification-launch-v1', 'definition': {'network': 'bridge'}}
        with patch.object(guest.os, 'geteuid', return_value=0), patch.object(guest, 'read', return_value=json.dumps(firmware).encode()), patch.object(guest.os, 'mkdir') as mkdir:
            with self.assertRaisesRegex(ValueError, 'qualification_firmware_invalid'):
                guest.main()
            mkdir.assert_not_called()

    def test_failed_boot_observation_never_repairs(self):
        guest.GUEST = {'planHash': 'a'*64}
        calls = []
        def native(request, operation=None):
            calls.append(request)
            return {'ok': False, 'installed': True, 'ready': False}
        try:
            with patch.object(guest, 'native', side_effect=native),patch.object(guest,'execute',return_value=b'{"verified":true}'),patch.object(guest,'event'):
                with self.assertRaisesRegex(ValueError, 'qualification_boot_not_ready'):
                    guest.observe_boot()
            self.assertEqual([c['operation'] for c in calls], ['verify'])
            self.assertEqual(calls[0]['level'], 'ready')
        finally:
            del guest.GUEST

    def test_operator_work_and_interruption_precede_retained_resume(self):
        guest.GUEST={'planHash':'a'*64}
        calls=[]
        work={'workspaceId':'owned-work','dataHash':'b'*64}
        def execute(argv,data,**kwargs):
            calls.append(kwargs['operation'])
            return json.dumps(work).encode()
        def native(request,operation=None):
            calls.append(operation)
            return {'interrupted':True} if operation=='interrupt' else {'ok':True}
        try:
            with patch.object(guest,'execute',side_effect=execute),patch.object(guest,'native',side_effect=native),patch.object(guest,'event'),patch.object(guest,'publish'):
                guest.retained_after_operator_work()
            self.assertEqual(calls,['operator-work','interrupt','retained','operator-work-verify'])
        finally:
            del guest.GUEST

    def test_native_request_uses_sealed_bytes_and_bound_frame(self):
        helper = b'fixture-executable-bytes'
        pathlib.Path(guest.ROOT, 'helper').write_bytes(helper)
        guest.LAUNCH = {'helperDigest': hashlib.sha256(helper).hexdigest()}
        request = {'operation': 'inspect', 'sequence': 0, 'plan_hash': 'a' * 64, 'plan': {}}

        def execute(argv, data, operator=None, pass_fds=(), **kwargs):
            self.assertEqual(argv[1:], [request['plan_hash'], guest.digest(request)])
            fd = pass_fds[0]
            seals = guest.fcntl.fcntl(fd, guest.fcntl.F_GET_SEALS)
            self.assertTrue(seals & guest.fcntl.F_SEAL_WRITE)
            self.assertEqual(os.pread(fd, len(helper), 0), helper)
            self.assertEqual(struct.unpack('>I', data[:4])[0], len(data) - 4)
            self.assertEqual(json.loads(data[4:]), request)
            body = b'{"observed":true}'
            return struct.pack('>I', len(body)) + body

        with patch.object(guest, 'execute', side_effect=execute):
            self.assertEqual(guest.native(request), {'observed': True})

    def test_host_firmware_copy_is_immutable_and_hash_checked(self):
        spec = importlib.util.spec_from_file_location('qemu', pathlib.Path(__file__).with_name('qualification-qemu.py'))
        qemu = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(qemu)
        with tempfile.TemporaryFile(dir=guest.ROOT) as file:
            file.write(b'confirmed bytes')
            file.flush()
            fd = qemu.sealed_copy(file.fileno(), 1024, hashlib.sha256(b'confirmed bytes').hexdigest())
            try:
                with self.assertRaises(PermissionError):
                    os.pwrite(fd, b'x', 0)
                self.assertEqual(os.pread(fd, 1024, 0), b'confirmed bytes')
                with self.assertRaisesRegex(ValueError, 'qualification_firmware_changed'):
                    qemu.sealed_copy(file.fileno(), 1024, '0' * 64)
            finally:
                os.close(fd)

    def test_readonly_image_fd_still_changes_through_late_hardlink(self):
        image = pathlib.Path(guest.ROOT, 'image.raw')
        image.write_bytes(b'approved')
        fd = os.open(image, os.O_RDONLY)
        try:
            approved = hashlib.sha256(os.pread(fd, 8, 0)).hexdigest()
            alias = pathlib.Path(guest.ROOT, 'late-alias')
            os.link(image, alias)
            alias.write_bytes(b'mutated!')
            self.assertNotEqual(hashlib.sha256(os.pread(fd, 8, 0)).hexdigest(), approved)
            self.assertEqual(os.pread(fd, 8, 0), b'mutated!')
        finally:
            os.close(fd)

    def test_traversal_in_bundle_refuses_before_file_copy(self):
        entry = {'path': '../foreign', 'sha256': hashlib.sha256(b'x').hexdigest(), 'bytes': 1, 'mode': 420}
        bundle = {'version': 'concord-qualification-bundle-v1', 'source': {'dirty': False, 'manifest': [entry]},
                  'files': [{'path': '../foreign', 'mode': 420, 'bytes': 'eA=='}]}
        launch = {'sourceHash': guest.digest([entry])}
        with self.assertRaisesRegex(ValueError, 'qualification_source_path'):
            guest.install_bundle(launch, bundle, guest.OPERATOR)
        self.assertEqual(list(pathlib.Path(guest.ROOT, 'source').iterdir()), [])


if __name__ == '__main__':
    unittest.main()
