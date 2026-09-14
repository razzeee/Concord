"""Sealed-input primitive. VM execution is blocked on private disk ownership."""
import fcntl
import hashlib
import json
import os
import sys


def sealed_copy(fd, limit, expected):
    data = os.pread(fd, limit + 1, 0)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('qualification_firmware_changed')
    sealed = os.memfd_create('concord-qualification-input', os.MFD_ALLOW_SEALING)
    position = 0
    while position < len(data):
        position += os.write(sealed, data[position:])
    fcntl.fcntl(sealed, fcntl.F_ADD_SEALS,
                fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
    return sealed


def main():
    raise ValueError('qualification_private_execution_storage_unresolved')


if __name__ == '__main__':
    # The launch path remains disabled until the execution disk, not only the
    # firmware, has an enforced immutable-base/private-copy handoff.
    raise SystemExit('qualification_private_execution_storage_unresolved')
