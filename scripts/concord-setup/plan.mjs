import { createHash } from "node:crypto";
import { imageRoles, requiredWriteSteps } from "./images.mjs";
import { validateQualificationEvidence } from "./qualification.mjs";

export const canonical = (value) => {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value))
    return String(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  throw Error("plan_value_invalid");
};
export const digest = (value) =>
  createHash("sha256").update(canonical(value)).digest("hex");
export const bytesDigest = (value) =>
  createHash("sha256").update(value).digest("hex");
// Qualification records bind the build inputs, not their own containing file.
// The complete source manifest still binds the qualification file separately.
export const buildSourceHash = (manifest) =>
  digest(
    manifest.filter(
      (entry) => entry.path !== "scripts/concord-setup/qualified-fedora.json",
    ),
  );
export const paths = Object.freeze({
  backing: "/var/lib/concord/workspaces.xfs",
  workspace: "/srv/concord-workspaces",
  runtime: "/srv/concord-runner",
  source: "/srv/concord-runner/command-sources",
  sourceStore: "/var/lib/concord/source-store",
  home: "/var/lib/concord/runner-home",
  config: "/etc/concord",
  deployment: "/etc/concord/deployments/concord-pilot",
  journal: "/var/lib/concord/install/concord-pilot",
});
export const operationIds = Object.freeze([
  "revalidate",
  "packages",
  "account",
  "storage",
  "mounts",
  "configuration",
  "images",
  "secrets",
  "infrastructure",
  "stores",
  "bootstrap",
  "finalize_pool",
  "quiesce",
  "activate",
  "preflight",
  "ready",
  "physical_acceptance",
  "onboarding",
  "browser_acceptance",
]);
export const setupSecretNames = Object.freeze([
  "database-admin",
  "database",
  "repository_encryption",
  "runner_bearer",
  "runner_signing",
  "runner_verification",
  "administrator",
  "reviewer",
  "transport",
]);
export const secretNames = Object.freeze([
  ...setupSecretNames,
  "forgejo_admin",
  "forgejo_provider",
  "forgejo_secret_key",
  "forgejo_internal",
  "forgejo_jwt",
]);
export const infrastructureVolumes = Object.freeze([
  "postgres-data",
  "forgejo-data",
]);
export const artifactDirectory = "/var/lib/concord/app-data/artifacts";

function hasSharedArtifactAccess(directory, runnerUid) {
  if (!Array.isArray(directory?.acl)) return false;
  const writers = [1000, runnerUid];
  if (![0, ...writers].includes(directory.owner)) return false;
  const required = [
    "user::rwx",
    "group::---",
    "mask::rwx",
    "other::---",
    "default:user::rwx",
    "default:group::---",
    "default:mask::rwx",
    "default:other::---",
  ];
  for (const uid of writers) {
    if (uid !== directory.owner) required.push(`user:${uid}:rwx`);
    required.push(`default:user:${uid}:rwx`);
  }
  const allowed = new Set(required);
  if (writers.includes(directory.owner))
    allowed.add(`user:${directory.owner}:rwx`);
  return (
    required.every((entry) => directory.acl.includes(entry)) &&
    directory.acl.every((entry) => allowed.has(entry))
  );
}

export function reserveStorage(reservations) {
  const filesystems = new Map();
  for (const { filesystem, available, bytes, path } of reservations) {
    if (
      !filesystem ||
      ![available, bytes].every((v) => Number.isSafeInteger(v) && v >= 0)
    )
      throw Error("storage_unverified");
    const row = filesystems.get(filesystem) ?? {
      filesystem,
      available,
      required: 0,
      remaining: 0,
      paths: [],
    };
    row.available = Math.min(row.available, available);
    row.required += bytes;
    row.paths.push(path);
    if (!Number.isSafeInteger(row.required)) throw Error("storage_unverified");
    row.remaining = row.available - row.required;
    filesystems.set(filesystem, row);
  }
  return [...filesystems.values()]
    .map((row) => ({ ...row, paths: row.paths.sort() }))
    .sort((a, b) => a.filesystem.localeCompare(b.filesystem));
}

export function chooseAccount({ users, groups, subuids, subgids }) {
  if (
    ![users, groups, subuids, subgids].every(Array.isArray) ||
    users.some(
      (u) =>
        !u.name || !Number.isInteger(u.uid) || u.uid < 0 || u.uid > 4294967294,
    ) ||
    groups.some(
      (g) =>
        !g.name || !Number.isInteger(g.gid) || g.gid < 0 || g.gid > 4294967294,
    )
  )
    throw Error("account_records_invalid");
  if (
    users.some((v) => v.name === "concord-runner") ||
    groups.some((v) => v.name === "concord-runner")
  )
    throw Error("account_conflict");
  if (groups.some((group) => group.members?.includes("concord-runner")))
    throw Error("account_conflict");
  for (const ranges of [subuids, subgids])
    if (
      ranges.some(
        (r) =>
          !Number.isSafeInteger(r.start) ||
          !Number.isSafeInteger(r.count) ||
          r.start < 1 ||
          r.count < 1 ||
          r.start + r.count > 4294967295,
      )
    )
      throw Error("subordinate_records_invalid");
  const intersects = (start, count, other, length) =>
    start < other + length && other < start + count;
  const selectId = (ids, ranges) => {
    for (let id = 999; id >= 100; id--)
      if (
        !ids.includes(id) &&
        !ranges.some((r) => intersects(id, 1, r.start, r.count))
      )
        return id;
    throw Error("account_allocation_unavailable");
  };
  const groupIds = [
    ...groups.map((g) => g.gid),
    ...users.map((u) => u.gid).filter(Number.isInteger),
  ];
  const uid = selectId(
      users.map((u) => u.uid),
      subuids,
    ),
    gid = selectId(groupIds, subgids);
  const range = (ids, ranges) => {
    let start = 100000;
    while (start + 65536 < 4294967295) {
      const conflicts = [
        ...ranges,
        ...ids.map((start) => ({ start, count: 1 })),
      ].filter((r) => intersects(start, 65536, r.start, r.count));
      if (!conflicts.length) return start;
      start = Math.max(...conflicts.map((r) => r.start + r.count));
    }
    throw Error("subordinate_allocation_unavailable");
  };
  return {
    name: "concord-runner",
    uid,
    gid,
    subuidStart: range([...users.map((u) => u.uid), uid], subuids),
    subgidStart: range([...groupIds, gid], subgids),
    count: 65536,
    home: paths.home,
    shell: "/usr/sbin/nologin",
  };
}

function qualifiedRecipe(facts, recipes, source) {
  const recipe = recipes?.recipes?.find(
    (r) => r.release === facts.release && r.architecture === facts.architecture,
  );
  if (
    !recipe ||
    recipe.version !== "concord-fedora-qualification-v1" ||
    recipe.podman !== "5.8.4" ||
    recipe.crun !== "1.28" ||
    recipe.sourceHash !== buildSourceHash(source.manifest)
  )
    return null;
  try {
    validateQualificationEvidence(recipe);
  } catch {
    return null;
  }
  if (recipe.evidence.host.kernel !== facts.kernel) return null;
  if (
    !/^[a-f0-9]{64}$/.test(recipe.selinuxPolicyDigest ?? "") ||
    (facts.privilegedInspection &&
      facts.privilegedInspection.selinuxPolicyDigest !==
        recipe.selinuxPolicyDigest)
  )
    return null;
  if (
    !Number.isSafeInteger(recipe.buildBytes) ||
    recipe.buildBytes <= 0 ||
    !Number.isSafeInteger(recipe.applicationBytes) ||
    recipe.applicationBytes <= 0
  )
    return null;
  if (
    !recipe.writeBudgets ||
    typeof recipe.writeBudgets !== "object" ||
    Array.isArray(recipe.writeBudgets)
  )
    return null;
  const totals = { build: 0, application: 0 };
  for (const [key, row] of Object.entries(recipe.writeBudgets)) {
    if (
      !key ||
      key.length > 1024 ||
      !row ||
      Object.keys(row).length !== 2 ||
      !Object.hasOwn(totals, row.role) ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes <= 0
    )
      return null;
    totals[row.role] += row.bytes;
  }
  if (
    totals.build !== recipe.buildBytes ||
    totals.application !== recipe.applicationBytes
  )
    return null;
  const required = requiredWriteSteps(recipe.images);
  if (
    Object.keys(required).length !== Object.keys(recipe.writeBudgets).length ||
    Object.entries(required).some(
      ([key, role]) => recipe.writeBudgets[key]?.role !== role,
    )
  )
    return null;
  if (
    !Array.isArray(recipe.packages) ||
    !recipe.packages.length ||
    recipe.packages.some(
      (p) =>
        !/^[a-zA-Z0-9_.+:-]+$/.test(p.nevra ?? "") ||
        !/^[a-f0-9]{64}$/.test(p.sha256 ?? "") ||
        !p.repository ||
        !p.signer,
    )
  )
    return null;
  if (
    !recipe.images ||
    !imageRoles.every((k) =>
      /^\S+@sha256:[a-f0-9]{64}$/.test(recipe.images[k] ?? ""),
    )
  )
    return null;
  return recipe;
}

export function planInstallation(facts, recipes, source) {
  const recipe = qualifiedRecipe(facts, recipes, source);
  return deriveInstallation(facts, recipe, source);
}

// Shared derivation only. Public validation always selects a reviewed recipe.
// The guest driver may explore a candidate, but cannot pass validatePlan.
export function deriveInstallation(facts, recipe, source) {
  const blockers = [...(facts.blockers ?? [])];
  if (facts.os !== "fedora") blockers.push("host_family_unsupported");
  if (!(facts.cpus >= 2)) blockers.push("two_cpus_required");
  if (
    !facts.operator ||
    ![facts.operator.uid, facts.operator.gid].every(
      (value) => Number.isInteger(value) && value > 0,
    ) ||
    !facts.operator.name ||
    !facts.operator.home?.startsWith("/") ||
    !Array.isArray(facts.operator.groups)
  )
    blockers.push("nonroot_operator_required");
  if (!recipe) blockers.push("fedora_recipe_unqualified");
  if (!facts.systemd || !facts.cgroupV2 || facts.selinux !== "Enforcing")
    blockers.push("host_isolation_unverified");
  if (!facts.docker?.id || !facts.docker?.endpoint?.startsWith("unix:///"))
    blockers.push("application_docker_unverified");
  const compose = String(facts.docker?.compose ?? "")
    .replace(/^v/, "")
    .split(".")
    .map(Number);
  if (
    compose.length !== 3 ||
    compose.some((v) => !Number.isInteger(v)) ||
    compose[0] < 2 ||
    (compose[0] === 2 &&
      (compose[1] < 24 || (compose[1] === 24 && compose[2] < 4)))
  )
    blockers.push("compose_version_unsupported");
  if (source.dirty || !source.manifest?.length || !source.helperDigest)
    blockers.push("source_snapshot_unverified");
  if (!facts.privilegedInspection)
    blockers.push("privileged_inspection_required");
  if (facts.reserved?.length) blockers.push("reserved_resource_conflict");
  if (facts.occupiedPorts?.some((p) => [14180, 13000, 14103].includes(p)))
    blockers.push("port_conflict");
  let account = null;
  try {
    account = chooseAccount(facts.accounts);
  } catch (error) {
    blockers.push(
      error.message === "account_conflict"
        ? error.message
        : "account_allocation_unverified",
    );
  }
  if (account && !hasSharedArtifactAccess(facts.artifactDirectory, account.uid))
    blockers.push("artifact_directory_acl_required");
  if (
    !facts.applicationFilesystemId ||
    facts.artifactDirectory?.filesystemId !== facts.applicationFilesystemId
  )
    blockers.push("artifact_filesystem_unverified");
  const packages = recipe
    ? recipe.packages.filter(
        (p) =>
          !(facts.packages ?? []).some(
            (v) => v.name === p.name && v.nevra === p.nevra,
          ),
      )
    : [];
  if (packages.some((p) => facts.packages?.some((v) => v.name === p.name)))
    blockers.push("package_replacement_forbidden");
  if (packages.length) blockers.push("package_installation_decision_required");
  let reservations = [];
  if (recipe && facts.filesystems) {
    try {
      reservations = reserveStorage([
        {
          ...facts.filesystems.backing,
          path: paths.backing,
          bytes: 17179869184,
        },
        {
          ...facts.filesystems.source,
          path: paths.sourceStore,
          bytes: 36507222016,
        },
        {
          ...facts.filesystems.build,
          path: paths.home,
          bytes: recipe.buildBytes,
        },
        {
          ...facts.filesystems.application,
          path: facts.docker.root,
          bytes: recipe.applicationBytes,
        },
      ]);
      if (reservations.some((r) => r.remaining < 0))
        blockers.push("storage_insufficient");
    } catch {
      blockers.push("storage_unverified");
    }
  } else blockers.push("storage_unverified");
  const plan = {
    version: "concord-install-plan-v1",
    source,
    host: facts,
    hostHash: digest(facts),
    qualification: recipe,
    deployment: {
      project: "concord-pilot",
      docker: facts.docker ?? null,
      origin: "http://127.0.0.1:14180",
      ports: { web: 14180, forgejo: 13000, transport: 14103 },
      cookieSecure: false,
    },
    account,
    paths,
    storage: {
      bytes: 17179869184,
      reservations,
      slots: Array.from({ length: 4 }, (_, i) => ({
        id: `slot-0${i + 1}`,
        projectId: 10001 + i,
        bytes: 1073741824,
      })),
    },
    packages,
    operations: operationIds.map((id, sequence) => ({ id, sequence })),
    secrets: secretNames,
    derivation: {
      installation: "random-uuid-once-before-intent",
      filesystem: "random-uuid-once-before-file-intent",
      runtime: "bootstrap-measured-marker-and-journal",
      images: "rootless-build-measured-manifest-and-config",
      secrets: "random-32-bytes-once-protected-files",
    },
    fixture: {
      version: "concord-pilot-fixture-v1",
      physical: true,
      browser: ["desktop", "narrow"],
      retained: true,
    },
    blockers: [...new Set(blockers)].sort(),
    executable: blockers.length === 0,
  };
  return plan;
}

export function validatePlan(plan) {
  const expected = [
    "version",
    "source",
    "host",
    "hostHash",
    "qualification",
    "deployment",
    "account",
    "paths",
    "storage",
    "packages",
    "operations",
    "secrets",
    "derivation",
    "fixture",
    "blockers",
    "executable",
  ];
  if (
    !plan ||
    canonical(Object.keys(plan).sort()) !== canonical(expected.sort())
  )
    throw Error("plan_fields_invalid");
  const rebuilt = planInstallation(
    plan.host,
    { recipes: plan.qualification ? [plan.qualification] : [] },
    plan.source,
  );
  if (canonical(rebuilt) !== canonical(plan))
    throw Error("plan_content_invalid");
  return plan;
}
