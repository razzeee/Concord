import { bytesDigest, digest } from "./plan.mjs";

// This literal is part of the administrator-reviewed sudo command. No imports
// from the checkout, user site, Python environment or Node dependency tree.
export const bootstrap = String.raw`import os, sys, stat, hashlib, fcntl
try:
    invoking_uid = int(os.environ.get('SUDO_UID', os.getuid()))
    invoking_gid = int(os.environ.get('SUDO_GID', os.getgid()))
    if invoking_uid <= 0 or invoking_gid <= 0:
        raise ValueError()
    os.environ.clear()
    os.chdir('/')
    path, expected, binding, request_binding = sys.argv[1:]
    if any(len(value) != 64 or any(c not in '0123456789abcdef' for c in value) for value in (binding, request_binding)):
        raise ValueError()
    parts = path.split('/')[1:]
    if not path.startswith('/') or not parts or any(p in ('', '.', '..') for p in parts):
        raise ValueError()
    parent = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    installed = path.startswith('/usr/local/libexec/concord-setup/') and parts[-1] == 'concord-setup-host'
    for part in parts[:-1]:
        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        ancestor = os.fstat(child)
        if installed and (ancestor.st_uid != 0 or ancestor.st_mode & 0o022):
            raise ValueError()
        os.close(parent)
        parent = child
    source = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    os.close(parent)
    info = os.fstat(source)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 33554432 or info.st_size < 1:
        raise ValueError()
    if info.st_uid != invoking_uid and not (installed and info.st_uid == 0 and not info.st_mode & 0o022):
        raise ValueError()
    target = os.memfd_create('concord-reviewed-host-helper', os.MFD_ALLOW_SEALING)
    hashed = hashlib.sha256()
    total = 0
    while True:
        chunk = os.read(source, 65536)
        if not chunk:
            break
        total += len(chunk)
        if total > 33554432:
            raise ValueError()
        hashed.update(chunk)
        view = memoryview(chunk)
        while view:
            view = view[os.write(target, view):]
    os.close(source)
    if total != info.st_size or hashed.hexdigest() != expected:
        raise ValueError()
    os.fchmod(target, 0o500)
    fcntl.fcntl(target, fcntl.F_ADD_SEALS, fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
    os.execve(target, ['concord-setup-host', binding, request_binding], {'PATH':'/usr/bin:/usr/sbin:/bin:/sbin','LANG':'C','LC_ALL':'C','CONCORD_OPERATOR_UID':str(invoking_uid),'CONCORD_OPERATOR_GID':str(invoking_gid)})
except Exception:
    os.write(2, b'concord_bootstrap_refused\n')
    sys.exit(3)
`;

export function bootstrapCommand(helper, hash, planHash, request) {
  if (
    !helper.startsWith("/") ||
    helper
      .split("/")
      .slice(1)
      .some((v) => !v || v === "." || v === "..") ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    !/^[a-f0-9]{64}$/.test(planHash)
  )
    throw Error("bootstrap_input_invalid");
  if (
    !request ||
    request.plan_hash !== planHash ||
    request.sequence !== 0 ||
    !["apply", "resume", "status", "inspect", "verify"].includes(
      request.operation,
    )
  )
    throw Error("bootstrap_request_invalid");
  const requestDigest = digest(request);
  return {
    executable: "/usr/bin/sudo",
    arguments: [
      "--",
      "/usr/bin/python3",
      "-I",
      "-S",
      "-c",
      bootstrap,
      helper,
      hash,
      planHash,
      requestDigest,
    ],
    bootstrapDigest: bytesDigest(bootstrap),
    helper,
    helperDigest: hash,
    planHash,
    requestDigest,
  };
}

export function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > 1048576) throw Error("helper_frame_too_large");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, body]);
}

export function unframe(bytes) {
  if (
    bytes.length < 4 ||
    bytes.readUInt32BE() > 1048576 ||
    bytes.length !== 4 + bytes.readUInt32BE()
  )
    throw Error("helper_response_invalid");
  return JSON.parse(bytes.subarray(4).toString("utf8"));
}
