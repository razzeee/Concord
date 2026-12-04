import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { CommandSourceDeadline } from "./command-source-deadline.js";

// flock locks the shared open-file description. Writers inherit the descriptor,
// so a runner crash does not unlock a mirror while its Git child is still alive.
export async function acquireCommandLock(
  root: string,
  key: string,
  timeoutMs = 10_000,
  deadline?: CommandSourceDeadline,
): Promise<FileHandle> {
  deadline?.remaining();
  await mkdir(join(root, "locks"), { recursive: true, mode: 0o700 });
  const file = await open(
    join(root, "locks", createHash("sha256").update(key).digest("hex")),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const wait = deadline ? deadline.remaining(timeoutMs) : timeoutMs;
    await new Promise<void>((resolve, reject) => {
      const child = spawn("flock", ["-x", "-w", String(wait / 1000), "3"], {
        stdio: ["ignore", "ignore", "ignore", file.fd],
        env: { PATH: "/usr/bin:/bin" },
      });
      const abort = () => {
        child.kill("SIGKILL");
      };
      deadline?.signal.addEventListener("abort", abort, { once: true });
      if (deadline?.signal.aborted) abort();
      child.once("error", () => reject(new Error("source_lock_unavailable")));
      child.once("close", (code) => {
        deadline?.signal.removeEventListener("abort", abort);
        try {
          deadline?.remaining();
        } catch (error) {
          reject(error);
          return;
        }
        if (code === 0) resolve();
        else reject(new Error("source_lock_unavailable"));
      });
    });
    deadline?.remaining();
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function withCommandLock<T>(
  root: string,
  key: string,
  work: (lock: FileHandle) => Promise<T>,
  timeoutMs = 10_000,
  deadline?: CommandSourceDeadline,
) {
  const lock = await acquireCommandLock(root, key, timeoutMs, deadline);
  try {
    deadline?.remaining();
    const result = await work(lock);
    deadline?.remaining();
    return result;
  } finally {
    await lock.close();
  }
}
