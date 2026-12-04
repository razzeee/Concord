import { lstat, open, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";

export async function readEmergency(root, installationId, trustedUid = 0) {
  const directory = await lstat(root);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== trustedUid ||
    directory.mode & 0o022
  )
    throw Error("emergency_scope_untrusted");
  const read = async (name) => {
    const file = await open(
      join(root, name),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== trustedUid ||
        stat.nlink !== 1 ||
        stat.mode & 0o022 ||
        stat.size > 4096
      )
        throw Error("emergency_marker_untrusted");
      return JSON.parse(await file.readFile("utf8"));
    } finally {
      await file.close();
    }
  };
  const scope = await read("scope.json");
  if (
    scope.version !== "concord-emergency-v1" ||
    scope.installationId !== installationId ||
    Object.keys(scope).length !== 2
  )
    throw Error("emergency_scope_changed");
  let generation = 0;
  for (const name of await readdir(root)) {
    if (!name.startsWith("stop-")) continue;
    if (!/^stop-[0-9]{20}$/.test(name)) throw Error("emergency_marker_invalid");
    const value = Number(name.slice(5));
    const info = await lstat(join(root, name));
    if (
      !Number.isSafeInteger(value) ||
      value < 1 ||
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.uid !== trustedUid ||
      info.nlink !== 1 ||
      info.mode & 0o022
    )
      throw Error("emergency_marker_untrusted");
    generation = Math.max(generation, value);
  }
  let active = generation > 0;
  if (active)
    try {
      const cleared = await read(
        `clear-${String(generation).padStart(20, "0")}`,
      );
      active =
        cleared.installationId !== installationId ||
        cleared.generation !== generation ||
        Object.keys(cleared).length !== 2;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  return { installationId, generation, active };
}

export async function assertEmergencyOpen(
  root,
  installationId,
  expectedGeneration,
  trustedUid = 0,
) {
  const state = await readEmergency(root, installationId, trustedUid);
  if (
    state.active ||
    (expectedGeneration !== undefined &&
      state.generation !== expectedGeneration)
  )
    throw Error("emergency_stop_active");
  return state.generation;
}

export async function guardedStart(check, start, stop) {
  const generation = await check();
  let result;
  try {
    result = await start();
  } catch (error) {
    try {
      await check(generation);
    } catch {
      await stop(undefined);
    }
    throw error;
  }
  try {
    await check(generation);
  } catch (error) {
    await stop(result);
    throw error;
  }
  return result;
}
