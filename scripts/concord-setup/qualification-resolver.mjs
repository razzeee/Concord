import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { imageRoles, requiredWriteSteps } from "./images.mjs";
import { bytesDigest, digest, buildSourceHash } from "./plan.mjs";
import { recordQuery } from "./qualification-candidate.mjs";
import { openPath } from "./qualification-files.mjs";

export { imageRoles };
export const providerPaths = [
  "/usr/bin/podman",
  "/usr/bin/crun",
  "/usr/bin/newuidmap",
  "/usr/bin/newgidmap",
  "/usr/sbin/mkfs.xfs",
  "/usr/sbin/xfs_io",
  "/usr/bin/mount",
  "/usr/sbin/useradd",
  "/usr/bin/systemctl",
  "/usr/sbin/semanage",
  "/usr/bin/node",
  "/usr/bin/python3",
  "/usr/bin/docker",
];
export const rpmdbHash = (packages) =>
  digest(packages.map((p) => `${p.name}\t${p.nevra}`).sort());
export function exactKeys(v, keys) {
  if (
    !v ||
    Object.getPrototypeOf(v) !== Object.prototype ||
    Object.keys(v).sort().join("\0") !== [...keys].sort().join("\0")
  )
    throw Error("qualification_fields_invalid");
}
export function validateInputs(v) {
  exactKeys(v, [
    "version",
    "images",
    "repositories",
    "writeBudgets",
    "marginBytes",
  ]);
  if (v.version !== "concord-qualification-inputs-v1")
    throw Error("qualification_inputs_invalid");
  exactKeys(v.images, imageRoles);
  if (
    Object.values(v.images).some(
      (x) => typeof x !== "string" || !/^\S+@sha256:[a-f0-9]{64}$/.test(x),
    )
  )
    throw Error("qualification_images_unpinned");
  const steps = requiredWriteSteps(v.images);
  exactKeys(v.writeBudgets, Object.keys(steps));
  for (const [k, b] of Object.entries(v.writeBudgets)) {
    exactKeys(b, ["role", "bytes"]);
    if (
      b.role !== steps[k] ||
      !Number.isSafeInteger(b.bytes) ||
      b.bytes <= v.marginBytes
    )
      throw Error("qualification_budget_invalid");
  }
  if (
    !Number.isSafeInteger(v.marginBytes) ||
    v.marginBytes < 1 ||
    !Array.isArray(v.repositories) ||
    !v.repositories.length ||
    v.repositories.length > 64 ||
    v.repositories.reduce((n, r) => n + (r.payloads?.length ?? 0), 0) > 4096
  )
    throw Error("qualification_inputs_invalid");
  const ids = new Set();
  for (const r of v.repositories) {
    exactKeys(r, ["id", "repomd", "primary", "payloads"]);
    if (
      !/^[a-zA-Z0-9_-]+$/.test(r.id) ||
      ids.has(r.id) ||
      !Array.isArray(r.payloads) ||
      !r.payloads.length ||
      [r.repomd, r.primary, ...r.payloads].some(
        (p) => typeof p !== "string" || !p.startsWith("/") || p !== resolve(p),
      )
    )
      throw Error("qualification_repository_invalid");
    ids.add(r.id);
  }
  return v;
}
export async function openRegular(path, limit = 32 * 1024 ** 2) {
  if (resolve(path) !== path) throw Error("qualification_path_invalid");
  const f = await openPath(path);
  try {
    const s = await f.stat();
    if (!s.isFile() || s.nlink !== 1 || s.size > limit)
      throw Error("qualification_file_invalid");
    return f;
  } catch (e) {
    await f.close();
    throw e;
  }
}
async function identity(f) {
  const s = await f.stat({ bigint: true }),
    hash = createHash("sha256");
  for await (const chunk of f.createReadStream({ start: 0, autoClose: false }))
    hash.update(chunk);
  const a = await f.stat({ bigint: true });
  if (s.size !== a.size || s.mtimeNs !== a.mtimeNs || s.ctimeNs !== a.ctimeNs)
    throw Error("qualification_file_changed");
  return {
    sha256: hash.digest("hex"),
    bytes: Number(s.size),
    stamp: Object.fromEntries(
      ["dev", "ino", "mode", "uid", "gid", "nlink", "mtimeNs", "ctimeNs"].map(
        (k) => [k, String(s[k])],
      ),
    ),
  };
}
function fdQuery(argv, fds, capture = false) {
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd: "/",
    env: {
      PATH: "/usr/bin:/usr/sbin",
      LANG: "C",
      LC_ALL: "C",
      HOME: "/nonexistent",
    },
    stdio: ["ignore", "pipe", "pipe", ...fds],
    timeout: 30000,
    maxBuffer: 32 * 1024 ** 2,
  });
  if (r.status !== 0 || r.error) throw Error("qualification_read_query_failed");
  const text = r.stdout.toString("utf8");
  return capture
    ? { text, sha256: bytesDigest(r.stdout), argv, exitCode: r.status }
    : text;
}
export async function readRepository(repository) {
  const repomd = await openRegular(repository.repomd),
    primary = await openRegular(repository.primary).catch(async (error) => {
      await repomd.close();
      throw error;
    });
  try {
    const before = [await identity(repomd), await identity(primary)];
    const result = JSON.parse(
      fdQuery(
        [
          "/usr/bin/python3",
          "-I",
          "-S",
          fileURLToPath(new URL("./cached-primary.py", import.meta.url)),
        ],
        [repomd.fd, primary.fd],
      ),
    );
    if (
      digest(before) !==
        digest([await identity(repomd), await identity(primary)]) ||
      result.repomdSha256 !== before[0].sha256 ||
      result.primarySha256 !== before[1].sha256
    )
      throw Error("qualification_metadata_changed");
    const payloads = [];
    for (const path of repository.payloads) {
      const f = await openRegular(path, 2 * 1024 ** 3);
      try {
        const captured = await identity(f);
        const nevra = fdQuery(
          ["/usr/bin/rpm", "-qp", "--qf", "%{NEVRA}", "/proc/self/fd/3"],
          [f.fd],
        ).trim();
        const signed = fdQuery(
            ["/usr/bin/rpm", "--checksig", "--verbose", "/proc/self/fd/3"],
            [f.fd],
            true,
          ),
          signature = signed.text;
        const signers = [
          ...signature.matchAll(/Signature, key ID ([0-9a-f]+): OK/g),
        ].map((x) => x[1]);
        if (!signers.length || /NOT OK|NOKEY|NOTTRUSTED/i.test(signature))
          throw Error("qualification_rpm_signature_unknown");
        if (digest(captured) !== digest(await identity(f)))
          throw Error("qualification_payload_changed");
        const matches = result.packages.filter(
          (p) => p.nevra === nevra && p.sha256 === captured.sha256,
        );
        if (matches.length !== 1)
          throw Error("qualification_payload_metadata_mismatch");
        payloads.push({
          ...matches[0],
          repository: repository.id,
          signer: [...new Set(signers)].sort().join(","),
          payloadBytes: captured.bytes,
          signature: signed,
        });
      } finally {
        await f.close();
      }
    }
    return {
      id: repository.id,
      repomd: before[0],
      primary: before[1],
      payloads,
    };
  } finally {
    await repomd.close();
    await primary.close();
  }
}
export function resolveInstalled(providers, installed, repositories) {
  const packages = [];
  for (const row of providers) {
    const matches = repositories
      .flatMap((r) => r.payloads)
      .filter((p) => p.name === row.name && p.nevra === row.nevra);
    if (
      !installed.some((p) => p.name === row.name && p.nevra === row.nevra) ||
      matches.length !== 1
    )
      throw Error("qualification_installed_payload_unresolved");
    const { name, nevra, sha256, repository, signer } = matches[0];
    if (!packages.some((p) => p.nevra === nevra))
      packages.push({ name, nevra, sha256, repository, signer });
  }
  return packages.sort((a, b) => a.nevra.localeCompare(b.nevra));
}
export async function resolveCandidate(
  source,
  facts,
  inputs,
  dependencies = {},
) {
  validateInputs(inputs);
  const query = dependencies.query ?? recordQuery,
    observations = [];
  const read = (argv) => {
    const r = query(argv);
    observations.push(r);
    if (r.exitCode !== 0 || r.error || r.stdout.truncated || r.stderr.truncated)
      throw Error("qualification_provider_unknown");
    return r.stdout.text.trim();
  };
  const providers = [];
  const add = (text) => {
    for (const line of text.split("\n").filter(Boolean)) {
      const [name, nevra, ...extra] = line.split("\t");
      if (extra.length || !name || !nevra)
        throw Error("qualification_provider_invalid");
      if (!providers.some((p) => p.nevra === nevra))
        providers.push({ name, nevra });
    }
  };
  if (
    typeof facts.kernel !== "string" ||
    !/^[a-zA-Z0-9_.+-]+$/.test(facts.kernel)
  )
    throw Error("qualification_kernel_unknown");
  for (const path of [
    ...providerPaths,
    `/usr/lib/modules/${facts.kernel}/vmlinuz`,
  ])
    add(read(["/usr/bin/rpm", "-qf", "--qf", "%{NAME}\t%{NEVRA}\n", path]));
  if (
    read(["/usr/bin/podman", "--version"]) !== "podman version 5.8.4" ||
    !/^crun version 1\.28(?:\n|$)/.test(read(["/usr/bin/crun", "--version"])) ||
    !read(["/usr/bin/node", "--version"]).startsWith("v24.")
  )
    throw Error("qualification_tool_version_unqualified");
  // RPM resolves installed capabilities only. No DNF solver or transaction runs.
  for (let i = 0; i < providers.length; i++) {
    if (providers.length > 512) throw Error("qualification_dependency_limit");
    for (const requirement of read([
      "/usr/bin/rpm",
      "-q",
      "--requires",
      "--",
      providers[i].nevra,
    ])
      .split("\n")
      .filter(Boolean)) {
      if (requirement.startsWith("rpmlib(")) continue;
      add(
        read([
          "/usr/bin/rpm",
          "-q",
          "--whatprovides",
          "--qf",
          "%{NAME}\t%{NEVRA}\n",
          "--",
          requirement,
        ]),
      );
    }
  }
  const repositories = [];
  for (const repository of inputs.repositories)
    repositories.push(
      await (dependencies.repository ?? readRepository)(repository),
    );
  const packages = resolveInstalled(providers, facts.packages, repositories);
  if (!facts.docker?.endpoint?.startsWith("unix:///"))
    throw Error("qualification_local_images_unknown");
  for (const image of Object.values(inputs.images)) {
    const rows = JSON.parse(
      read([
        "/usr/bin/docker",
        "--host",
        facts.docker.endpoint,
        "image",
        "inspect",
        image,
      ]),
    );
    if (
      rows.length !== 1 ||
      rows[0].Os !== "linux" ||
      rows[0].Architecture !== "amd64" ||
      !rows[0].RepoDigests?.includes(image) ||
      !/^sha256:[a-f0-9]{64}$/.test(rows[0].Id ?? "")
    )
      throw Error("qualification_local_image_identity_changed");
  }
  const totals = { build: 0, application: 0 };
  for (const b of Object.values(inputs.writeBudgets)) totals[b.role] += b.bytes;
  if (Object.values(totals).some((n) => !Number.isSafeInteger(n)))
    throw Error("qualification_budget_overflow");
  return {
    version: "concord-qualified-input-candidate-v1",
    sourceHash: buildSourceHash(source.manifest),
    inputsHash: digest(inputs),
    rpmdbHash: rpmdbHash(facts.packages),
    repositories,
    observations,
    recipe: {
      version: "concord-fedora-qualification-v1",
      release: "44",
      architecture: "x64",
      podman: "5.8.4",
      crun: "1.28",
      sourceHash: buildSourceHash(source.manifest),
      packages,
      images: inputs.images,
      writeBudgets: inputs.writeBudgets,
      buildBytes: totals.build,
      applicationBytes: totals.application,
      selinuxPolicyDigest: null,
      provenance: { rpmdbHash: rpmdbHash(facts.packages), repositories },
      evidence: null,
    },
    executable: false,
  };
}
