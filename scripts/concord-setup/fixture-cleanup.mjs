import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export async function reclaimPhysicalFixture(input) {
  if (
    process.getuid() === 0 ||
    !/^[a-f0-9-]{36}$/.test(input.fixtureId ?? "") ||
    !/^[a-f0-9-]{36}$/.test(input.installationId ?? "")
  )
    throw Error("fixture_cleanup_identity_invalid");
  const root = `/var/lib/concord/acceptance/${input.fixtureId}/work`;
  const directory = await lstat(root);
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid() ||
    directory.mode & 0o077
  )
    throw Error("fixture_cleanup_directory_changed");
  const marker = JSON.parse(
    await readFile(join(root, ".concord-pilot-fixture.json"), "utf8"),
  );
  const cleanup = JSON.parse(
    await readFile(join(root, "physical-cleanup.json"), "utf8"),
  );
  if (
    marker.fixtureId !== input.fixtureId ||
    marker.installationId !== input.installationId ||
    cleanup.fixtureId !== input.fixtureId ||
    cleanup.state !== "verified" ||
    cleanup.sourceCleanup !== "completed" ||
    cleanup.workspaceCleanup !== "completed"
  )
    throw Error("fixture_cleanup_unverified");
  const retained = new Set([
    ".concord-pilot-fixture.json",
    "physical-report.json",
    "physical-cleanup.json",
  ]);
  for (const entry of await readdir(root))
    if (!retained.has(entry))
      await rm(join(root, entry), { recursive: true, force: false });
  const after = await lstat(root);
  if (
    after.dev !== directory.dev ||
    after.ino !== directory.ino ||
    (await readdir(root)).some((entry) => !retained.has(entry))
  )
    throw Error("fixture_cleanup_directory_changed");
  return {
    state: "verified",
    fixtureId: input.fixtureId,
    retained: [...retained].sort(),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 4096) throw Error("fixture_cleanup_input_invalid");
      chunks.push(chunk);
    }
    process.stdout.write(
      `${JSON.stringify(await reclaimPhysicalFixture(JSON.parse(Buffer.concat(chunks).toString("utf8"))))}\n`,
    );
  } catch {
    console.error("fixture_cleanup_refused");
    process.exitCode = 3;
  }
}
