import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";

export const imageRoles = Object.freeze([
  "postgres",
  "forgejo",
  "node",
  "nginx",
  "rust",
  "playwright",
]);

export const supervisorBases = [
  "rust:1-alpine@sha256:a10e64dd139b7387337c7fbe8aca31b959b57b2fd4c8ae20a02cf1d6ea424dce",
  "node:24-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf",
];

export function requiredWriteSteps(images) {
  return Object.fromEntries([
    ["builder-metadata", "build"],
    ["import:command", "build"],
    ...[
      ...new Set([
        ...["node", "nginx", "rust", "playwright"].map(
          (role) => images?.[role],
        ),
        ...supervisorBases,
      ]),
    ].map((image) => [`base:${image}`, "build"]),
    ...["api", "worker", "runner", "web", "command", "browser"].flatMap(
      (role) =>
        ["build", "export", "copy"].map((operation) => [
          `${operation}:${role}`,
          "build",
        ]),
    ),
    ...["postgres", "forgejo"].map((role) => [
      `docker-pull:${role}`,
      "application",
    ]),
    ...["api", "worker", "runner", "web", "browser"].map((role) => [
      `docker-load:${role}`,
      "application",
    ]),
    ["application-data", "application"],
  ]);
}

export async function archiveIdentity(path, { rootOwned = false } = {}) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== (rootOwned ? 0 : process.getuid()) ||
      stat.mode & (rootOwned ? 0o022 : 0o077)
    )
      throw Error("image_archive_untrusted");
    const hash = createHash("sha256");
    for await (const bytes of file.createReadStream({ autoClose: false }))
      hash.update(bytes);
    return { sha256: hash.digest("hex"), bytes: stat.size };
  } finally {
    await file.close();
  }
}

function imageDigest(value) {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
}

export function runBuildTool(program, args, environment, descriptor, observed) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      env: environment,
      cwd: "/",
      stdio: [
        "ignore",
        "pipe",
        "pipe",
        ...(descriptor === undefined ? [] : [descriptor]),
      ],
    });
    const chunks = [];
    let bytes = 0,
      errorBytes = 0,
      overflow = false;
    const stdoutHash = createHash("sha256"),
      stderrHash = createHash("sha256");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30 * 60 * 1000);
    child.stdout.on("data", (chunk) => {
      stdoutHash.update(chunk);
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) {
        overflow = true;
        child.kill("SIGKILL");
      } else chunks.push(chunk);
    });
    // Build errors can include registry credentials. Never forward raw output.
    child.stderr.on("data", (chunk) => {
      stderrHash.update(chunk);
      errorBytes += chunk.length;
      if (errorBytes > 8 * 1024 * 1024) {
        overflow = true;
        child.kill("SIGKILL");
      }
    });
    child.once("error", () => {
      clearTimeout(timer);
      reject(Error("image_tool_failed"));
    });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      try {
        await observed?.({
          argv: [program, ...args],
          exitCode: code,
          signal,
          stdout: {
            bytes,
            sha256: stdoutHash.digest("hex"),
            limitBytes: 8 * 1024 * 1024,
            truncated: overflow,
          },
          stderr: {
            bytes: errorBytes,
            sha256: stderrHash.digest("hex"),
            limitBytes: 8 * 1024 * 1024,
            truncated: overflow,
          },
        });
        if (code !== 0 || overflow) reject(Error("image_tool_failed"));
        else resolve(Buffer.concat(chunks).toString("utf8"));
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function buildLocalImages(input, dependencies = {}) {
  const uid = dependencies.uid?.() ?? process.getuid();
  if (
    uid === 0 ||
    uid !== input.uid ||
    !/^[a-f0-9-]{36}$/.test(input.installation) ||
    !input.source?.startsWith("/") ||
    !input.archiveRoot?.startsWith("/")
  )
    throw Error("builder_identity_invalid");
  const environment = {
    PATH: "/usr/bin:/bin",
    LANG: "C",
    HOME: `/var/lib/concord/runner-home`,
    XDG_RUNTIME_DIR: `/run/user/${uid}`,
    CONTAINERS_CONF: "/etc/concord/podman-containers.conf",
  };
  const run =
    dependencies.run ??
    ((program, args, descriptor) =>
      runBuildTool(program, args, environment, descriptor));
  const record = dependencies.record,
    space = dependencies.space;
  const completeSpace = dependencies.completeSpace ?? (async () => {});
  if (!record || !space) throw Error("build_journal_required");
  await space("builder-metadata", environment.HOME);
  const info = JSON.parse(
    await run("/usr/bin/podman", ["info", "--format", "json"]),
  );
  if (info.host?.security?.rootless !== true)
    throw Error("builder_not_rootless");
  const graphRoot = info.store?.graphRoot;
  if (
    typeof graphRoot !== "string" ||
    !graphRoot.startsWith(`${environment.HOME}/`)
  )
    throw Error("builder_storage_unqualified");
  await completeSpace("builder-metadata");
  if (
    !["node", "nginx", "rust", "playwright"].every((k) =>
      /^\S+@sha256:[a-f0-9]{64}$/.test(input.imageInputs[k] ?? ""),
    )
  )
    throw Error("build_inputs_unpinned");
  const inspect = async (name) => {
    const rows = JSON.parse(
      await run("/usr/bin/podman", ["image", "inspect", name]),
    );
    if (rows.length !== 1 || !/^(sha256:)?[a-f0-9]{64}$/.test(rows[0].Id ?? ""))
      throw Error("built_image_unverified");
    return {
      ...rows[0],
      Id: rows[0].Id.startsWith("sha256:")
        ? rows[0].Id
        : `sha256:${rows[0].Id}`,
    };
  };
  const commandImageChecks = (actual, name) => {
    const references = (actual.RepoDigests ?? []).filter(
      (value) =>
        value.startsWith(`${name}@sha256:`) &&
        /^[a-f0-9]{64}$/.test(value.split("@sha256:")[1]),
    );
    if (
      references.length !== 1 ||
      actual.Config?.Labels?.["concord.supervisor"] !==
        "command-supervisor-v1" ||
      actual.Config?.Labels?.["concord.attestation"] !==
        "command-attestation-v2" ||
      Object.keys(actual.Config?.Volumes ?? {}).length
    )
      throw Error("command_image_digest_unqualified");
    return references[0];
  };
  const resumed =
    input.resume && typeof input.resume === "object" ? input.resume : {};
  for (const image of new Set([
    ...Object.values(input.imageInputs),
    ...supervisorBases,
  ])) {
    if (input.bases?.[image]) {
      if ((await inspect(image)).Id !== input.bases[image].id)
        throw Error("base_image_changed");
      await completeSpace(`base:${image}`);
      continue;
    }
    await space(`base:${image}`, graphRoot);
    await record({ operation: "base_image", state: "intent", image });
    await run("/usr/bin/podman", ["pull", image]);
    const actual = await inspect(image);
    await record({
      operation: "base_image",
      state: "verified",
      image,
      id: actual.Id,
    });
    await completeSpace(`base:${image}`);
  }
  const output = {};
  for (const target of [
    "api",
    "worker",
    "runner",
    "web",
    "command",
    "browser",
  ]) {
    const name = `localhost/concord-${input.installation}/${target}`;
    const path = join(input.archiveRoot, `${target}.tar`);
    const prior = resumed[target];
    if (
      prior?.archive?.path === path &&
      prior.name === name &&
      imageDigest(prior.id) &&
      /^[a-f0-9]{64}$/.test(prior.archive.sha256 ?? "") &&
      Number.isSafeInteger(prior.archive.bytes)
    ) {
      const archive = await (dependencies.archive ?? archiveIdentity)(path);
      if (
        archive.sha256 !== prior.archive.sha256 ||
        archive.bytes !== prior.archive.bytes
      )
        throw Error("image_archive_changed");
      const actual = await inspect(name);
      if (actual.Id !== prior.id) throw Error("built_image_changed");
      const reference =
        target === "command" ? commandImageChecks(actual, name) : undefined;
      output[target] = {
        name,
        ...(reference ? { reference } : {}),
        id: actual.Id,
        archive: { path, ...archive },
      };
      await record({
        operation: "image",
        state: "verified",
        target,
        ...output[target],
        resumed: true,
      });
      continue;
    }
    const dockerfile =
      target === "web"
        ? "apps/web/Dockerfile"
        : target === "command"
          ? "apps/runner/supervisor/Dockerfile"
          : "Dockerfile";
    const args = [
      "build",
      "--pull=never",
      "--tag",
      name,
      "--file",
      join(input.source, dockerfile),
      ...(target === "command"
        ? []
        : [
            "--build-arg",
            `NODE_IMAGE=${input.imageInputs.node}`,
            "--build-arg",
            `NGINX_IMAGE=${input.imageInputs.nginx}`,
            "--build-arg",
            `PLAYWRIGHT_IMAGE=${input.imageInputs.playwright}`,
          ]),
      ...(["web", "command"].includes(target) ? [] : ["--target", target]),
      input.source,
    ];
    let actual, archive;
    const exported = input.exports?.[target];
    if (exported) {
      if (
        exported.path !== path ||
        exported.name !== name ||
        !imageDigest(exported.id)
      )
        throw Error("image_export_receipt_invalid");
      archive = await (dependencies.archive ?? archiveIdentity)(path);
      actual = await inspect(name);
      if (
        actual.Id !== exported.id ||
        archive.bytes !== exported.archive?.bytes ||
        archive.sha256 !== exported.archive?.sha256
      )
        throw Error("image_export_changed");
      await completeSpace(`build:${target}`);
    } else {
      await space(`build:${target}`, graphRoot);
      await record({ operation: "build", state: "intent", target, name, args });
      await run("/usr/bin/podman", args);
      actual = await inspect(name);
      await completeSpace(`build:${target}`);
      await space(`export:${target}`, input.archiveRoot);
      await record({
        operation: "export",
        state: "intent",
        target,
        path,
        id: actual.Id,
      });
      const reserved = await (
        dependencies.reserveArchive ?? ((path) => open(path, "wx", 0o600))
      )(path);
      try {
        const stat = await reserved.stat();
        await record({
          operation: "export",
          state: "created",
          target,
          path,
          device: String(stat.dev),
          inode: String(stat.ino),
        });
        await run(
          "/usr/bin/podman",
          [
            "save",
            "--format",
            target === "command" ? "oci-archive" : "docker-archive",
            "--output",
            "/proc/self/fd/3",
            name,
          ],
          reserved.fd,
        );
        await reserved.sync();
      } finally {
        await reserved.close();
      }
      // Hash the completed archive before any load/import operation. A load is
      // never allowed to become the first observation of an exported artifact.
      archive = await (dependencies.archive ?? archiveIdentity)(path);
      await record({
        operation: "export",
        state: "verified",
        target,
        name,
        path,
        id: actual.Id,
        archive,
      });
    }
    await completeSpace(`export:${target}`);
    if (target === "command") {
      await space("import:command", graphRoot);
      await record({
        operation: "import_command",
        state: "intent",
        target,
        path,
        ...archive,
      });
      await run("/usr/bin/podman", ["load", "--input", path]);
      actual = await inspect(name);
      const reference = commandImageChecks(actual, name);
      const byDigest = await inspect(reference);
      if (byDigest.Id !== actual.Id)
        throw Error("command_image_digest_mismatch");
      await completeSpace("import:command");
      output.command = {
        name,
        reference,
        id: actual.Id,
        archive: { path, ...archive },
      };
    } else
      output[target] = { name, id: actual.Id, archive: { path, ...archive } };
    await record({
      operation: "image",
      state: "verified",
      target,
      ...output[target],
    });
  }
  return output;
}
