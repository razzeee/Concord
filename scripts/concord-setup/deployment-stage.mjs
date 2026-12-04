import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { digest, setupSecretNames } from "./plan.mjs";
import { renderDeployment } from "./compose.mjs";
import { createDockerSession } from "./docker-session.mjs";
import { createLocalEffects } from "./operator-effects.mjs";
import { prepareAcceptanceFixture } from "./acceptance-fixture.mjs";

const stages = new Set([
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
  "onboarding",
  "physical_acceptance",
  "browser_acceptance",
]);
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fileName = (value) =>
  typeof value === "string" &&
  value.split("/").every((part) => part && part !== "." && part !== "..") &&
  !value.startsWith("/");
const safeSecret = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 8192 &&
  // oxlint-disable-next-line no-control-regex
  !/[\x00-\x1f\x7f]/.test(value);

function callRpc(rpc) {
  if (typeof rpc === "function") return rpc;
  if (rpc && typeof rpc.request === "function") return rpc.request.bind(rpc);
  throw Error("deployment_rpc_invalid");
}

function validateContext(context) {
  if (
    !context ||
    !uuid(context.installationId) ||
    !hash(context.sourceHash) ||
    !context.snapshotRoot ||
    !context.deploymentDir
  )
    throw Error("deployment_context_invalid");
  if (!context.plan || context.plan.version !== "concord-install-plan-v1")
    throw Error("deployment_plan_invalid");
  context.planHash ??= digest(context.plan);
  return context;
}

function stageName(stage) {
  const name = typeof stage === "string" ? stage : (stage?.name ?? stage?.id);
  if (!stages.has(name)) throw Error("deployment_stage_invalid");
  return name;
}

function receiptStore(context) {
  if (
    !context.receipts ||
    typeof context.receipts !== "object" ||
    Array.isArray(context.receipts)
  )
    context.receipts = {};
  return context.receipts;
}

async function effect(context, request, key, phase, receipt) {
  const result = await request("effect", { key, phase, receipt });
  if (phase === "verified") receiptStore(context)[key] = { phase, receipt };
  return result;
}

async function transaction(context, request, key, work) {
  const prior = receiptStore(context)[key];
  if (
    prior?.phase === "verified" &&
    !context.verifyOnly &&
    !["resume", "acceptance"].includes(context.mode)
  )
    return prior.receipt;
  if (prior?.phase === "verified") {
    const checked = await request("verify-stage", {
      stage: key.slice("stage:".length),
      receipt: prior.receipt,
    });
    if (!checked || (checked.verified !== true && checked.ready !== true))
      throw Error("deployment_reinspection_failed");
    return prior.receipt;
  }
  await effect(context, request, key, "intent", prior?.receipt ?? null);
  const result = await work(prior?.receipt);
  await effect(context, request, key, "verified", result);
  return result;
}

async function artifact(request, name, content) {
  if (
    !fileName(name) ||
    typeof content !== "string" ||
    Buffer.byteLength(content) > 1_048_576
  )
    throw Error("deployment_artifact_invalid");
  return request("artifact", { name, content, secret: false });
}

async function existingSecret(request, name, generate) {
  let found;
  try {
    found = await request("read-secret", { name });
  } catch (error) {
    if (error?.message !== "secret_missing") throw error;
  }
  const value = typeof found === "string" ? found : found?.value;
  if (value !== undefined) {
    if (!safeSecret(value)) throw Error("deployment_secret_invalid");
    return value;
  }
  const valueToStore = generate();
  if (!safeSecret(valueToStore)) throw Error("deployment_secret_invalid");
  await request("secret", { name, value: valueToStore });
  return valueToStore;
}

function randomSecret() {
  return randomBytes(32).toString("base64url");
}

async function secretsStage(context, request) {
  const values = {};
  for (const name of setupSecretNames)
    values[name] = await existingSecret(request, name, randomSecret);
  // The signing key has a separate encoding contract from the other values.
  if (
    Buffer.from(values.runner_signing, "base64").length !== 32 &&
    Buffer.from(values.runner_signing, "base64url").length !== 32
  )
    throw Error("deployment_signing_key_invalid");
  return { names: setupSecretNames, generated: setupSecretNames.length };
}

async function requiredSecret(request, name) {
  const found = await request("read-secret", { name });
  const value = typeof found === "string" ? found : found?.value;
  if (!safeSecret(value)) throw Error("deployment_provider_secret_missing");
  return value;
}

function dbUrl() {
  return "postgres://concord_app@postgres:5432/concord";
}

async function publishServiceConfigurations(context, request, values) {
  const configs = {
    api: {
      DATABASE_URL: dbUrl(),
      PGPASSWORD: values.database,
      REPOSITORY_ENCRYPTION_KEY: values.repository_encryption,
      RUNNER_TOKEN: values.runner_bearer,
      RUNNER_VERIFICATION_TOKEN: values.runner_verification,
    },
    worker: {
      DATABASE_URL: dbUrl(),
      PGPASSWORD: values.database,
      REPOSITORY_ENCRYPTION_KEY: values.repository_encryption,
      RUNNER_TOKEN: values.runner_bearer,
      RUNNER_SIGNING_KEY: values.runner_signing,
      RUNNER_VERIFICATION_TOKEN: values.runner_verification,
      PROVISIONING_FORGEJO_TOKEN: values.forgejo_provider,
    },
    runner: {
      RUNNER_TOKEN: values.runner_bearer,
      RUNNER_SIGNING_KEY: values.runner_signing,
      RUNNER_VERIFICATION_TOKEN: values.runner_verification,
    },
    "command-transport": { ACCEPTANCE_PROXY_TOKEN: values.transport },
    "pilot-tool": {
      DATABASE_URL: dbUrl(),
      DATABASE_ADMIN_URL: "postgres://concord_install@postgres:5432/concord",
      PGPASSWORD: values.database,
      DATABASE_ADMIN_PASSWORD: values.database_admin,
      PILOT_ADMIN_PASSWORD: values.administrator,
      PILOT_REVIEWER_PASSWORD: values.reviewer,
      PROVISIONING_FORGEJO_URL: "http://forgejo:3000",
      PROVISIONING_FORGEJO_TOKEN: values.forgejo_provider,
    },
  };
  const published = [];
  for (const [role, serviceValues] of Object.entries(configs)) {
    const content = JSON.stringify({
      version: "concord-service-secrets-v1",
      role,
      uid: role === "runner" ? identity(context, "serviceUid") : 1000,
      installationId: context.installationId,
      values: serviceValues,
    });
    await request("secret", { name: `services/${role}.json`, value: content });
    published.push(`services/${role}.json`);
  }
  return { files: published.sort(), roles: Object.keys(configs).sort() };
}

export function imagesFromBuild(context, built, loaded) {
  built = built?.archives ?? built;
  const qualification = context.plan.qualification?.images ?? {};
  const result = {
    postgres: qualification.postgres,
    forgejo: qualification.forgejo,
  };
  for (const role of ["api", "worker", "runner", "web"]) {
    const image = loaded?.[role] ?? built?.[role];
    if (image?.reference) result[role] = image.reference;
  }
  const command = built?.command?.reference ?? loaded?.command?.reference;
  if (
    !/^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(command ?? "") ||
    !Object.values(result).every(
      (value) =>
        typeof value === "string" &&
        (value.startsWith("sha256:") || /@sha256:[a-f0-9]{64}$/.test(value)),
    )
  )
    throw Error("deployment_images_unverified");
  return { images: result, commandImage: command };
}

function identity(context, name) {
  return (
    context[name] ?? context.identities?.[name] ?? context.receipts?.[name]
  );
}

export function dockerFor(context, request, dependencies = {}) {
  const docker = context.plan.deployment?.docker ?? context.docker;
  if (!docker?.endpoint) throw Error("deployment_docker_missing");
  return createDockerSession(
    {
      endpoint: docker.endpoint,
      daemonId: docker.id,
      context: docker.context,
      project: context.plan.deployment.project,
      installationId: context.installationId,
      snapshotRoot: context.snapshotRoot,
      deploymentDir: context.deploymentDir,
    },
    {
      archiveIdentity: dependencies.archiveIdentity,
      emergency: dependencies.emergency,
      registerActor: (data) => request("early-actor", data),
      retireActor: (data) => request("early-actor-retire", data),
      beginOperation: (data) => request("daemon-operation", data),
      completeOperation: (data) => request("daemon-operation-complete", data),
      beginReplacement: () => request("replacement-begin", {}),
      finishReplacement: (key) => request("replacement-finish", { key }),
      run: (args, options) => request("docker", { args, options }),
      reserve: async (key) => {
        if ((await request("space", { key })).reserved !== true)
          throw Error("deployment_space_unverified");
      },
      complete: async (key) => {
        if ((await request("space-complete", { key })).completed !== true)
          throw Error("deployment_space_unverified");
      },
    },
  );
}

async function imagesStage(context, request) {
  const built = await request("build-images", {
    context: { ...context, receipts: undefined },
  });
  if (!built || typeof built !== "object")
    throw Error("deployment_build_unverified");
  const docker = dockerFor(context, request);
  const archives = built.archives ?? built;
  const loadable = Object.fromEntries(
    Object.entries(archives).map(([service, archive]) => {
      const source = archive.archive ?? archive;
      return [
        service,
        {
          ...archive,
          ...source,
          name:
            archive.name ??
            `localhost/concord-${context.installationId}/${service}`,
          archive: {
            path: source.path,
            sha256: source.sha256,
            bytes: source.bytes,
          },
          ...(archive.id ? { id: archive.id } : {}),
        },
      ];
    }),
  );
  const loaded = await docker.loadArchives(loadable);
  const upstream = await request("upstream-images", {});
  const resolved = imagesFromBuild(context, built, loaded);
  const poolId = identity(context, "poolId");
  const sourceStoreId = identity(context, "sourceStoreId");
  const serviceUid =
    identity(context, "serviceUid") ?? context.plan.account?.uid;
  const serviceGid =
    identity(context, "serviceGid") ?? context.plan.account?.gid;
  if (
    ![poolId, sourceStoreId].every(uuid) ||
    ![serviceUid, serviceGid].every(
      (value) => Number.isInteger(value) && value > 0,
    )
  )
    throw Error("deployment_identity_missing");
  const rendered = renderDeployment({
    installationId: context.installationId,
    poolId,
    sourceStoreId,
    serviceUid,
    serviceGid,
    commandImage: resolved.commandImage,
    images: resolved.images,
  });
  await artifact(request, "pilot.override.yaml", rendered.compose);
  await artifact(request, "pilot.env", rendered.environment);
  await artifact(request, "nginx.conf", rendered.nginx);
  return {
    built,
    loaded,
    upstream,
    images: resolved,
    configHash: createHash("sha256")
      .update(rendered.compose + rendered.environment + rendered.nginx)
      .digest("hex"),
  };
}

async function infrastructureStage(context, request) {
  const docker = dockerFor(context, request);
  const values = Object.fromEntries(
    await Promise.all(
      setupSecretNames.map(async (name) => [
        name,
        await existingSecret(request, name, randomSecret),
      ]),
    ),
  );
  values.database_admin = values["database-admin"];
  await request("secret", {
    name: "services/database-admin",
    value: values.database_admin,
  });
  for (const [name, consumer] of [
    ["forgejo_secret_key", "forgejo-secret-key"],
    ["forgejo_internal", "forgejo-internal"],
    ["forgejo_jwt", "forgejo-jwt"],
  ]) {
    await request("secret", {
      name: `services/${consumer}`,
      value: await requiredSecret(request, name),
    });
  }
  await request("provider-config", {
    name: "forgejo.ini",
    content: await readFile(new URL("./forgejo.ini", import.meta.url), "utf8"),
  });
  await publishServiceConfigurations(context, request, values);
  const volumes = await docker.createInfrastructure();
  await docker.startInfrastructure();
  const providers = await request("provider-bootstrap", {});
  for (const name of ["forgejo_admin", "forgejo_provider"])
    values[name] = await requiredSecret(request, name);
  const services = await publishServiceConfigurations(context, request, values);
  return { volumes, services, providers };
}

async function application(request, action, data = {}) {
  return request("application", { action, ...data });
}

async function storesStage(context, request) {
  const role = await application(request, "database-role");
  const database =
    context.database ??
    context.identities?.database ??
    (await application(request, "identity"));
  const migration = await application(request, "migrate", { database });
  const installation = await application(request, "initialize", {
    installation: {
      id: context.installationId,
      planHash: context.planHash,
      sourceHash: context.sourceHash,
      database,
    },
    database,
  });
  const queues = await application(request, "queues", {
    installation: { id: context.installationId },
    database,
  });
  const runtime = await request("runtime", {
    action: "initialize_stores",
    context: {
      installationId: context.installationId,
      storeId: identity(context, "storeId"),
      sourceStoreId: identity(context, "sourceStoreId"),
    },
  });
  return { database, role, migration, installation, queues, runtime };
}

async function bootstrapStage(context, request) {
  const result = await request("runtime", {
    action: "bootstrap",
    context: {
      installationId: context.installationId,
      poolId: identity(context, "poolId"),
      serviceUid: identity(context, "serviceUid"),
      serviceGid: identity(context, "serviceGid"),
      image:
        context.commandImage ??
        context.receipts?.["stage:images"]?.receipt?.images?.commandImage,
    },
  });
  if (!result?.journalId || !result?.markerId)
    throw Error("deployment_bootstrap_unverified");
  return result;
}

async function finalizePoolStage(context, request) {
  const result = await request("runtime", {
    action: "finalize_pool",
    context: {
      installationId: context.installationId,
      poolId: identity(context, "poolId"),
    },
  });
  if (!result) throw Error("deployment_pool_unverified");
  const application = await dockerFor(context, request).createApplication();
  await request("record-services", {});
  return { pool: result, application };
}

async function quiesceStage(context, request) {
  const observation = await request("live-observation", {
    installationId: context.installationId,
    phase: "draining",
  });
  return { observation, assessment: observation.assessment ?? observation };
}

async function activateStage(context, request) {
  const assessment =
    context.assessment ??
    context.receipts?.["stage:quiesce"]?.receipt?.assessment;
  const result = await request("runtime", {
    action: "activate",
    context: {
      installationId: context.installationId,
      poolId: identity(context, "poolId"),
      storeId: identity(context, "storeId"),
      sourceStoreId: identity(context, "sourceStoreId"),
      assessment,
    },
  });
  if (!result?.activated) throw Error("deployment_activation_unverified");
  return result;
}

async function preflightStage(context, request) {
  return request("preflight", {
    context: {
      installationId: context.installationId,
      planHash: context.planHash,
      sourceHash: context.sourceHash,
    },
  });
}

async function readyStage(context, request) {
  const result = await request("runner-ready", {});
  if (result?.ready !== true) throw Error("deployment_runner_not_ready");
  return { ready: true, scope: "runner-only", runner: result };
}

async function onboardingStage(context, request) {
  const fixture = await prepareAcceptanceFixture(context, request);
  const database = context.receipts?.["stage:stores"]?.receipt?.database;
  const users = await application(request, "onboard", {
    installation: { id: context.installationId },
    database,
  });
  const fixtureId = identity(context, "fixtureId");
  if (!uuid(fixtureId)) throw Error("deployment_fixture_identity_missing");
  const workspaces = [];
  for (const scope of Object.values(fixture.scopes.browser)) {
    const workspace = await application(request, "workspace", {
      installation: { id: context.installationId },
      fixtureId: scope.workspaceId,
      database,
    });
    if (workspace.workspaceId !== scope.workspaceId)
      throw Error("deployment_workspace_lineage_changed");
    workspaces.push(workspace);
  }
  return { users, workspaces, fixtureId };
}

async function retainedAcceptance(context, request, kind) {
  if (!context.verifyOnly) await prepareAcceptanceFixture(context, request);
  const { runRetainedAcceptance } = await import("./retained-acceptance.mjs");
  const retainedRpc = async (operation, data) => {
    if (operation === "launch") {
      if (
        data.fixtureId !== context.fixtureId ||
        !["physical", "browser"].includes(data.level)
      )
        throw Error("retained_launch_scope_invalid");
      return request("effect", {
        key: `acceptance-launch:${data.level}:${data.fixtureId}`,
        phase: "verified",
        receipt: {
          kind: "acceptance-launch",
          sourceHash: context.sourceHash,
          ...data,
        },
      });
    }
    if (operation === "journal") {
      if (!uuid(data.operationId))
        throw Error("retained_operation_scope_invalid");
      return request("effect", {
        key: `acceptance:${data.operationId}`,
        phase: data.phase,
        receipt: data.receipt,
      });
    }
    if (operation === "publication") {
      const result = await request(
        data.name === `physical-${context.fixtureId}.json`
          ? "physical-owner"
          : "artifact",
        data,
      );
      if (result?.name !== data.name || !result.identity)
        throw Error("retained_result_publication_unverified");
      return { ...result, published: true };
    }
    if (operation === "report") return request("fixture-read", data);
    if (operation === "reclaim") {
      const result = await request("fixture-reclaim", data);
      if (result.state !== "verified")
        throw Error("fixture_cleanup_unverified");
      return result;
    }
    if (operation === "prepare-browser")
      return request("browser-transport", data);
    if (operation === "resume-browser")
      return request("resume-browser-transport", data);
    if (operation === "secret" && data.action === "read")
      return request("read-secret", { name: data.name });
    if (operation === "identity") {
      const result = await request("identity", data);
      if (!uuid(result)) throw Error("retained_fixture_identity_changed");
      return result;
    }
    if (operation === "maintenance") return request(operation, data);
    throw Error("retained_root_rpc_kind_invalid");
  };
  const result = await runRetainedAcceptance(
    context,
    retainedRpc,
    kind === "physical_acceptance" ? "physical" : "browser",
  );
  if (result?.status !== "passed")
    throw Error("retained_acceptance_unverified");
  return result;
}

export async function executeStage(rawContext, rawStage, rpc) {
  const context = validateContext(rawContext);
  const name = stageName(rawStage);
  context.stage = name;
  const request = createLocalEffects(context, callRpc(rpc));
  const key = `stage:${name}`;
  if (
    context.acceptanceId &&
    ["physical_acceptance", "onboarding", "browser_acceptance"].includes(name)
  ) {
    const current = context.acceptanceReceipts?.[name];
    if (current)
      receiptStore(context)[key] = { phase: "verified", receipt: current };
    else delete receiptStore(context)[key];
  }
  const result = await transaction(context, request, key, async () => {
    if (name === "secrets") return secretsStage(context, request);
    if (name === "images") return imagesStage(context, request);
    if (name === "infrastructure") return infrastructureStage(context, request);
    if (name === "stores") return storesStage(context, request);
    if (name === "bootstrap") return bootstrapStage(context, request);
    if (name === "finalize_pool") return finalizePoolStage(context, request);
    if (name === "quiesce") return quiesceStage(context, request);
    if (name === "activate") return activateStage(context, request);
    if (name === "preflight") return preflightStage(context, request);
    if (name === "ready") return readyStage(context, request);
    if (name === "onboarding") return onboardingStage(context, request);
    return retainedAcceptance(context, request, name);
  });
  return {
    version: "concord-deployment-receipt-v1",
    stage: name,
    receipt: result,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  // The protocol reader is kept line-oriented so secret values never share a
  // shell command or an argument vector with the provider tools.
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const next = async () => {
    const row = await iterator.next();
    if (row.done || Buffer.byteLength(row.value) > 1_048_576)
      throw Error("deployment_channel_closed");
    return JSON.parse(row.value);
  };
  try {
    const input = await next();
    const result = await executeStage(
      input.context,
      input.stage,
      async (kind, data) => {
        process.stdout.write(
          `${JSON.stringify({ event: "request", kind, data })}\n`,
        );
        const response = await next();
        if (response.ok !== true) throw Error("deployment_rpc_refused");
        return response.result;
      },
    );
    process.stdout.write(`${JSON.stringify({ event: "result", result })}\n`);
  } catch {
    process.stderr.write("concord_deployment_stage_refused\n");
    process.exitCode = 3;
  } finally {
    lines.close();
  }
}
