import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";

export const fdPath = (directory, name) =>
  `/proc/self/fd/${directory.fd}/${name}`;
export async function openPath(
  path,
  directory = false,
  afterOpen = async () => {},
) {
  if (path !== resolve(path)) throw Error("qualification_path_invalid");
  let held = await open("/", constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    const parts = path.split("/").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const next = await open(
        fdPath(held, parts[i]),
        constants.O_RDONLY |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK |
          (directory || i < parts.length - 1 ? constants.O_DIRECTORY : 0),
      );
      await held.close();
      held = next;
      await afterOpen(parts[i]);
    }
    const result = held;
    held = null;
    return result;
  } finally {
    await held?.close();
  }
}
const stamp = (s) =>
  ["dev", "ino", "size", "mtimeNs", "ctimeNs"]
    .map((k) => String(s[k]))
    .join(":");
export async function readBounded(file, limit, afterChunk = async () => {}) {
  const before = await file.stat({ bigint: true });
  if (!before.isFile() || before.size > BigInt(limit))
    throw Error("qualification_file_unbounded");
  const chunks = [];
  let position = 0;
  while (position <= limit) {
    const b = Buffer.alloc(Math.min(65536, limit + 1 - position));
    const { bytesRead } = await file.read(b, 0, b.length, position);
    if (!bytesRead) break;
    position += bytesRead;
    if (position > limit) throw Error("qualification_file_unbounded");
    chunks.push(b.subarray(0, bytesRead));
    await afterChunk();
  }
  if (
    stamp(before) !== stamp(await file.stat({ bigint: true })) ||
    BigInt(position) !== before.size
  )
    throw Error("qualification_file_changed");
  return Buffer.concat(chunks);
}
