import { constants } from "node:fs";
import { open, readFile, stat, lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assertEmergencyOpen } from "./emergency-gate.mjs";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const safeRelative = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  !value.startsWith("/") &&
  !value.split("/").some((part) => !part || part === "." || part === "..");

export async function readProcessIdentity() {
  const bootId = (
    await readFile("/proc/sys/kernel/random/boot_id", "utf8")
  ).trim();
  const processStat = await readFile("/proc/self/stat", "utf8");
  const startTime = processStat
    .slice(processStat.lastIndexOf(")") + 2)
    .split(" ")[19];
  const namespace = await stat("/proc/self/ns/pid");
  if (
    !UUID.test(bootId) ||
    !/^\d+$/.test(startTime ?? "") ||
    !Number.isSafeInteger(namespace.ino)
  )
    throw Error("retained_process_identity_unavailable");
  return {
    bootId,
    pid: process.pid,
    startTime,
    pidNamespace: String(namespace.ino),
  };
}

async function trustedPublication(
  directory,
  name,
  interval = 50,
  authority = 0,
) {
  if (
    typeof directory !== "string" ||
    !directory.startsWith("/") ||
    !safeRelative(name)
  )
    throw Error("physical_publication_path_invalid");
  for (let parent = directory; ; parent = dirname(parent)) {
    const info = await lstat(parent);
    if (
      !info.isDirectory() ||
      ![0, authority].includes(info.uid) ||
      info.mode & 0o022
    )
      throw Error("physical_publication_parent_untrusted");
    if (parent === "/") break;
  }
  for (;;) {
    try {
      const file = await open(
        resolve(directory, name),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const info = await file.stat();
        if (
          !info.isFile() ||
          info.uid !== authority ||
          info.nlink !== 1 ||
          info.mode & 0o022 ||
          info.size > 1048576
        )
          throw Error("physical_publication_untrusted");
        return await file.readFile("utf8");
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, interval));
    }
  }
}

function assertOwnerPublication(value, identity) {
  let publication;
  try {
    publication = JSON.parse(value);
  } catch {
    throw Error("physical_owner_publication_invalid");
  }
  const owner = publication?.owner;
  if (
    publication?.version !== "concord-physical-owner-v1" ||
    !owner ||
    Object.keys(owner).length !== 4 ||
    ["bootId", "pid", "startTime", "pidNamespace"].some(
      (key) => owner[key] !== identity[key],
    ) ||
    !UUID.test(publication.installationId ?? "") ||
    !UUID.test(publication.fixtureId ?? "")
  )
    throw Error("physical_owner_publication_invalid");
  return publication;
}

export async function waitForRootPublication(
  directory,
  name,
  interval = 50,
  authority = 0,
) {
  return trustedPublication(directory, name, interval, authority);
}

export async function waitAndExec(
  {
    directory,
    name,
    node = process.execPath,
    arguments: args = [],
    environment = process.env,
  } = {},
  dependencies = {},
) {
  process.umask(0o077);
  const identity = await readProcessIdentity();
  process.stdout.write(
    `${JSON.stringify({ version: "concord-physical-entrypoint-v1", identity })}\n`,
  );
  const publication = assertOwnerPublication(
    await (dependencies.publication ?? waitForRootPublication)(directory, name),
    identity,
  );
  if (
    publication.installationId !== environment.CONCORD_INSTALLATION_ID ||
    name !== `physical-${publication.fixtureId}.json`
  )
    throw Error("physical_owner_lineage_changed");
  await (
    dependencies.emergency ??
    (() =>
      assertEmergencyOpen(
        "/etc/concord/deployments/concord-pilot/maintenance/emergency",
        environment.CONCORD_INSTALLATION_ID,
      ))
  )();
  if (
    typeof node !== "string" ||
    !node.startsWith("/") ||
    !Array.isArray(args) ||
    args.some((value) => typeof value !== "string" || value.includes("\u0000"))
  )
    throw Error("physical_exec_input_invalid");
  process.execve(node, [node, ...args], {
    ...environment,
    CONCORD_PHYSICAL_ACCEPTANCE: "1",
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await waitAndExec({
      directory: process.env.CONCORD_PHYSICAL_PUBLICATION_DIR,
      name: process.env.CONCORD_PHYSICAL_PUBLICATION_NAME,
      node: process.execPath,
      arguments: process.argv.slice(2),
    });
  } catch {
    console.error("concord_physical_entrypoint_refused");
    process.exitCode = 3;
  }
}
