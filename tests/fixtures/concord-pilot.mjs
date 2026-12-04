import { open, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname } from "node:path";

const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const exact = (value, keys) =>
  value &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");

export function physicalObjectPrefix(id) {
  if (!uuid(id)) throw Error("pilot_operation_invalid");
  return `workspaces/${id}/sessions/${id}/commands/${id}/executions/${id}/`;
}
export function fixtureBucketPrefixes(operations, workspaces) {
  if (
    !Array.isArray(operations) ||
    operations.some((id) => !uuid(id)) ||
    !Array.isArray(workspaces) ||
    workspaces.some((id) => !uuid(id))
  )
    throw Error("pilot_bucket_scope_invalid");
  return [
    ...operations.map(physicalObjectPrefix),
    ...workspaces.map((id) => `workspaces/${id}/`),
  ];
}

export function parsePilotFixture(value) {
  const keys = [
    "version",
    "installationId",
    "planHash",
    "poolId",
    "fixtureId",
    "origin",
    "databaseIdentity",
    "imagesHash",
    "configHash",
    "credentials",
    "workspaces",
    "repositories",
    "operations",
    "transport",
    "cleanup",
  ];
  const legacyStorage =
    value?.bucketPrefixes !== undefined || value?.sharedProbeKey !== undefined;
  if (legacyStorage) keys.push("bucketPrefixes", "sharedProbeKey");
  if (value?.scopes !== undefined) keys.push("scopes");
  if (
    !exact(value, keys) ||
    value.version !== "concord-pilot-fixture-v1" ||
    ![value.installationId, value.poolId, value.fixtureId].every(uuid) ||
    ![value.planHash, value.imagesHash, value.configHash].every(hash) ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.origin)
  )
    throw Error("pilot_fixture_invalid");
  if (
    !exact(value.databaseIdentity, ["database", "oid", "systemIdentifier"]) ||
    !value.databaseIdentity.database ||
    !/^\d+$/.test(value.databaseIdentity.oid) ||
    !/^\d+$/.test(value.databaseIdentity.systemIdentifier)
  )
    throw Error("pilot_database_identity_invalid");
  if (!exact(value.credentials, ["administrator", "reviewer", "transport"]))
    throw Error("pilot_credential_references_invalid");
  for (const reference of Object.values(value.credentials))
    if (
      typeof reference !== "string" ||
      !/^\/etc\/concord\/deployments\/concord-pilot\/[a-z0-9_/-]+$/.test(
        reference,
      ) ||
      reference.split("/").some((p) => p === "." || p === "..")
    )
      throw Error("pilot_credential_references_invalid");
  for (const key of ["workspaces", "repositories", "operations"])
    if (
      !Array.isArray(value[key]) ||
      value[key].length > 10000 ||
      value[key].some((id) => !uuid(id)) ||
      new Set(value[key]).size !== value[key].length
    )
      throw Error("pilot_fixture_scope_invalid");
  if (value.scopes !== undefined) {
    if (
      !exact(value.scopes, ["physical", "browser"]) ||
      !exact(value.scopes.physical, ["operationIds"]) ||
      !Array.isArray(value.scopes.physical.operationIds) ||
      value.scopes.physical.operationIds.length > 10000 ||
      value.scopes.physical.operationIds.length < 1 ||
      value.scopes.physical.operationIds.some(
        (id) => !value.operations.includes(id),
      ) ||
      new Set(value.scopes.physical.operationIds).size !==
        value.scopes.physical.operationIds.length
    )
      throw Error("pilot_physical_scope_invalid");
    if (!exact(value.scopes.browser, ["desktop", "narrow"]))
      throw Error("pilot_browser_scope_invalid");
    for (const name of ["desktop", "narrow"]) {
      const scope = value.scopes.browser[name];
      if (
        !exact(scope, ["operationId", "workspaceId"]) ||
        !value.operations.includes(scope.operationId) ||
        !value.workspaces.includes(scope.workspaceId)
      )
        throw Error("pilot_browser_scope_invalid");
    }
    if (
      value.scopes.browser.desktop.operationId ===
        value.scopes.browser.narrow.operationId ||
      value.scopes.browser.desktop.workspaceId ===
        value.scopes.browser.narrow.workspaceId
    )
      throw Error("pilot_browser_scope_invalid");
  }
  if (legacyStorage) {
    if (
      !Array.isArray(value.bucketPrefixes) ||
      JSON.stringify(value.bucketPrefixes) !==
        JSON.stringify(
          fixtureBucketPrefixes(
            value.scopes?.physical?.operationIds ?? [],
            value.workspaces,
          ),
        )
    )
      throw Error("pilot_bucket_scope_invalid");
    if (value.sharedProbeKey !== `runtime-probes/${value.poolId}`)
      throw Error("pilot_probe_scope_invalid");
  }
  if (
    !exact(value.transport, ["origin", "operationIds"]) ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.transport.origin) ||
    !Array.isArray(value.transport.operationIds) ||
    value.transport.operationIds.some((id) => !value.operations.includes(id))
  )
    throw Error("pilot_transport_scope_invalid");
  if (
    !Array.isArray(value.cleanup) ||
    value.cleanup.some(
      (row) =>
        !exact(row, ["operationId", "workspace", "source"]) ||
        !value.operations.includes(row.operationId) ||
        !["pending", "completed", "quarantined"].includes(row.workspace) ||
        !["pending", "completed", "quarantined"].includes(row.source),
    )
  )
    throw Error("pilot_cleanup_invalid");
  return value;
}

export function acceptanceOperationScope(fixture, level) {
  const parsed = parsePilotFixture(fixture);
  if (!parsed.scopes) throw Error("pilot_scope_missing");
  if (level === "physical") return [...parsed.scopes.physical.operationIds];
  if (level !== "browser") throw Error("pilot_level_invalid");
  return ["desktop", "narrow"].map((name) => ({
    name,
    ...parsed.scopes.browser[name],
  }));
}

export function verifyFixtureCleanup(fixture, cleanup) {
  const parsed = parsePilotFixture(fixture);
  if (
    !cleanup ||
    cleanup.fixtureId !== parsed.fixtureId ||
    cleanup.state !== "verified" ||
    cleanup.sourceCleanup !== "completed" ||
    cleanup.workspaceCleanup !== "completed" ||
    !Array.isArray(cleanup.operations) ||
    cleanup.operations.some((id) => !parsed.operations.includes(id))
  )
    throw Error("pilot_cleanup_unverified");
  return cleanup;
}

export async function readProtectedJson(path) {
  if (
    !path.startsWith("/") ||
    path
      .split("/")
      .slice(1)
      .some((v) => !v || v === "." || v === "..")
  )
    throw Error("pilot_file_path_invalid");
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const stat = await lstat(parent);
    if (!stat.isDirectory() || stat.uid !== 0 || stat.mode & 0o022)
      throw Error("pilot_file_parent_untrusted");
    if (parent === "/") break;
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      ![0, process.getuid()].includes(stat.uid) ||
      stat.mode & 0o077 ||
      stat.size > 1048576
    )
      throw Error("pilot_file_untrusted");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

export async function commandAcceptanceCredentials(environment = process.env) {
  if (!environment.CONCORD_PILOT_FIXTURE)
    return {
      requester: environment.BOOTSTRAP_EMAIL,
      reviewer: environment.MEMBER_EMAIL,
      password: environment.BOOTSTRAP_PASSWORD,
      reviewerPassword:
        environment.MEMBER_PASSWORD ?? environment.BOOTSTRAP_PASSWORD,
    };
  const fixture = parsePilotFixture(
    await readProtectedJson(environment.CONCORD_PILOT_FIXTURE),
  );
  const administrator = await readProtectedJson(
    fixture.credentials.administrator,
  );
  const reviewer = await readProtectedJson(fixture.credentials.reviewer);
  if (
    !exact(administrator, ["email", "password"]) ||
    !exact(reviewer, ["email", "password"]) ||
    administrator.email !== "admin@concord.invalid" ||
    reviewer.email !== "reviewer@concord.invalid" ||
    typeof administrator.password !== "string" ||
    typeof reviewer.password !== "string" ||
    administrator.password.length < 12 ||
    reviewer.password.length < 12 ||
    administrator.password === reviewer.password
  )
    throw Error("pilot_credentials_invalid");
  return {
    requester: administrator.email,
    reviewer: reviewer.email,
    password: administrator.password,
    reviewerPassword: reviewer.password,
  };
}
