import { access, constants } from "node:fs/promises";
import { join } from "node:path";

export async function requireCommandHostTools() {
  for (const tool of [
    "qemu-system-x86_64",
    "setpriv",
    "prlimit",
    "flock",
    "tar",
    "git",
    "fallocate",
    "chmod",
    "mkfs.ext4",
  ]) {
    const directories =
      tool === "mkfs.ext4"
        ? ["/usr/sbin", "/usr/bin", "/sbin", "/bin"]
        : ["/usr/bin", "/bin"];
    await Promise.any(
      directories.map((directory) =>
        access(join(directory, tool), constants.X_OK),
      ),
    );
  }
}
