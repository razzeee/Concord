"""Signal only a retained process generation, never a rediscovered name/PID."""
import json
import os
import signal
import sys

def stop(record):
    pid = record['pid']
    if not isinstance(pid, int) or pid < 1 or os.getuid() == 0:
        raise ValueError('qualification_process_invalid')
    fd = os.pidfd_open(pid)
    try:
        with open(f'/proc/{pid}/stat') as file:
            text = file.read(16384)
        with open('/proc/sys/kernel/random/boot_id') as file:
            boot = file.read(128).strip()
        start = text[text.rfind(')')+2:].split()[19]
        if os.stat(f'/proc/{pid}').st_uid != os.getuid() or start != record['startTime'] or boot != record['bootId'] or os.path.realpath(f'/proc/{pid}/exe') != record['executable']:
            raise ValueError('qualification_process_changed')
        signal.pidfd_send_signal(fd, signal.SIGKILL)
    finally:
        os.close(fd)

if __name__ == '__main__':
    data = sys.stdin.buffer.read(16385)
    if len(data) > 16384:
        raise ValueError('qualification_process_unbounded')
    stop(json.loads(data))
