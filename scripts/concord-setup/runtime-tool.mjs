import { DatabaseSync } from "node:sqlite";
import { open, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { openCommandStore } from "../../apps/runner/dist/command-store.js";
import { createCommandSources } from "../../apps/runner/dist/command-sources.js";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
  activateCommandEngine,
  verifyCommandPoolMarker,
  verifyCommandBootstrap,
} from "../../apps/runner/dist/command-bootstrap.js";
import { createCommandPodman } from "../../apps/runner/dist/command-podman.js";
import { readCommandPoolInventory } from "../../apps/runner/dist/command-pool.js";
import {
  engineActivationSchema,
  readEngineCheckpoint,
} from "../../apps/runner/dist/command-engine-state.js";
import {
  administratorFile,
  readLocalCutoverStores,
  assembleCutoverAssessment,
  verifyCutoverQuiescence,
} from "../command-runtime-cutover.mjs";
import { loadServiceSecrets } from "./service-config.mjs";

const deployment = "/etc/concord/deployments/concord-pilot";
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );

async function identityFile(path, id) {
  let file;
  try {
    file = await open(path, "wx", 0o600);
    await file.writeFile(id);
    await file.sync();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      stat.nlink !== 1 ||
      stat.mode & 0o077 ||
      (await file.readFile("utf8")) !== id
    )
      throw Error("runtime_store_identity_changed");
  } finally {
    await file?.close();
  }
  const parent = await open(join(path, ".."), "r");
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

export async function initializeRuntimeStores(
  root,
  { storeId, sourceStoreId },
) {
  if (process.getuid() === 0 || ![storeId, sourceStoreId].every(uuid))
    throw Error("runtime_store_identity_invalid");
  const signed = await openCommandStore(root);
  try {
    for (const table of [
      "nonces",
      "operations",
      "preparation_actions",
      "preparation_fences",
    ])
      if (
        signed.prepare(`select count(*) as count from ${table}`).get().count !==
        0
      )
        throw Error("runtime_store_not_fresh");
  } finally {
    signed.close();
  }
  const installation = process.env.CONCORD_INSTALLATION_ID;
  try {
    // This fixed operator-only one-shot runs before inventory/activation exists.
    // Normal service startup never takes this branch or clears its installation.
    delete process.env.CONCORD_INSTALLATION_ID;
    const sources = await createCommandSources(join(root, "command-sources"));
    await sources.close();
  } finally {
    if (installation !== undefined)
      process.env.CONCORD_INSTALLATION_ID = installation;
  }
  const source = new DatabaseSync(
    join(root, "command-sources/state/sources.sqlite"),
  );
  try {
    for (const table of ["targets", "deliveries", "reservations"])
      if (
        source.prepare(`select count(*) as count from ${table}`).get().count !==
        0
      )
        throw Error("runtime_store_not_fresh");
    source.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS source_identity(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL)",
    );
    source
      .prepare("INSERT OR IGNORE INTO source_identity VALUES(1,?)")
      .run(sourceStoreId);
    if (
      source.prepare("SELECT value FROM source_identity WHERE id=1").get()
        .value !== sourceStoreId
    )
      throw Error("source_store_identity_changed");
  } finally {
    source.close();
  }
  await identityFile(join(root, "command-state/identity"), storeId);
  await identityFile(
    join(root, "command-sources/state/identity"),
    sourceStoreId,
  );
  const receipt = { storeId, sourceStoreId, files: {} };
  for (const [name, path] of [
    ["signed", "command-state/operations.sqlite"],
    ["source", "command-sources/state/sources.sqlite"],
  ]) {
    const file = await open(
      join(root, path),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      receipt.files[name] = {
        device: String(stat.dev),
        inode: String(stat.ino),
        uid: stat.uid,
        gid: stat.gid,
        sha256: createHash("sha256")
          .update(await file.readFile())
          .digest("hex"),
      };
    } finally {
      await file.close();
    }
  }
  return receipt;
}

async function observedAssessment(root, evidence, nonce) {
  if (!uuid(nonce)) throw Error("runtime_assessment_nonce_invalid");
  const observation = await administratorFile(
    `${deployment}/live-assessment.json`,
  );
  if (
    observation.version !== "concord-live-assessment-v1" ||
    observation.nonce !== nonce ||
    !Array.isArray(observation.writers) ||
    !Array.isArray(observation.projectWriterIds)
  )
    throw Error("runtime_assessment_observation_invalid");
  const quiescence = await verifyCutoverQuiescence(
    root,
    undefined,
    observation.postgres,
    evidence,
    {
      projectWriters: async () => observation.projectWriterIds,
      inspectWriter: async (writer) => {
        const result = observation.writers.find(
          (value) => value.id === writer.id,
        );
        if (!result) throw Error("runtime_writer_missing");
        return result;
      },
    },
  );
  return assembleCutoverAssessment(
    observation.postgres,
    await readLocalCutoverStores(root),
    evidence,
    quiescence,
  );
}

export async function verifyRuntimeStores(root, { storeId, sourceStoreId }) {
  if (![storeId, sourceStoreId].every(uuid))
    throw Error("runtime_store_identity_invalid");
  const signed = new DatabaseSync(
    join(root, "command-state/operations.sqlite"),
    { readOnly: true },
  );
  try {
    for (const table of [
      "nonces",
      "operations",
      "preparation_actions",
      "preparation_fences",
    ])
      signed.prepare(`select 1 from ${table} limit 1`).all();
    if (
      (await readFile(join(root, "command-state/identity"), "utf8")) !== storeId
    )
      throw Error("runtime_store_identity_changed");
  } finally {
    signed.close();
  }
  const source = new DatabaseSync(
    join(root, "command-sources/state/sources.sqlite"),
    { readOnly: true },
  );
  try {
    for (const table of ["targets", "deliveries", "reservations"])
      source.prepare(`select 1 from ${table} limit 1`).all();
    if (
      source.prepare("select value from source_identity where id=1").get()
        ?.value !== sourceStoreId
    )
      throw Error("source_store_identity_changed");
    if (
      (await readFile(join(root, "command-sources/state/identity"), "utf8")) !==
      sourceStoreId
    )
      throw Error("source_store_identity_changed");
  } finally {
    source.close();
  }
  return { verified: true, storeId, sourceStoreId };
}

export async function verifyRuntimeActivation(root) {
  const activation = await readEngineCheckpoint(root);
  const inventory = await readCommandPoolInventory(
    "/etc/concord/runner-pool.json",
  );
  if (
    inventory.poolId !== activation.poolId ||
    inventory.markerId !== activation.markerId ||
    inventory.journalId !== activation.journalId
  )
    return { verified: false };
  return {
    verified: true,
    activationId: activation.activationId,
    inventoryDigest: activation.inventoryDigest,
  };
}

export async function verifyRuntimePool(root, client) {
  const inventory = await readCommandPoolInventory(
    "/etc/concord/runner-pool.json",
  );
  await verifyCommandPoolMarker(root, inventory, client);
  return {
    verified: true,
    poolId: inventory.poolId,
    journalId: inventory.journalId,
    markerId: inventory.markerId,
  };
}

export async function runtimeTask(input, reassess) {
  if (
    !input ||
    Object.keys(input).some(
      (key) => !["action", "epoch", "nonce"].includes(key),
    ) ||
    !uuid(input.epoch)
  )
    throw Error("runtime_operator_input_invalid");
  const request = await administratorFile(`${deployment}/runtime-request.json`);
  if (
    request.version !== "concord-runtime-operator-v1" ||
    request.installationId !== process.env.CONCORD_INSTALLATION_ID ||
    request.action !== input.action ||
    request.epoch !== input.epoch ||
    request.serviceUid !== process.getuid() ||
    request.serviceGid !== process.getgid() ||
    process.getuid() === 0
  )
    throw Error("runtime_operator_request_invalid");
  if (
    ![
      request.installationId,
      request.epoch,
      request.storeId,
      request.sourceStoreId,
      request.poolId,
    ].every(uuid) ||
    !/^[-a-z0-9./:_]+@sha256:[a-f0-9]{64}$/.test(request.image ?? "")
  )
    throw Error("runtime_operator_identity_invalid");
  const root = "/srv/concord-runner";
  const client = createCommandPodman(
    `/run/user/${request.serviceUid}/podman/podman.sock`,
  );
  switch (input.action) {
    case "initialize_stores":
      return initializeRuntimeStores(root, request);
    case "bootstrap":
      return bootstrapCommandPool(
        root,
        {
          poolId: request.poolId,
          serviceUid: request.serviceUid,
          serviceGid: request.serviceGid,
          image: request.image,
        },
        client,
      );
    case "finalize_pool":
      return finalizeCommandPool(
        root,
        await readCommandPoolInventory("/etc/concord/runner-pool.json"),
        client,
      );
    case "assess":
      return observedAssessment(
        root,
        await administratorFile(`${deployment}/fresh-quiescence.json`),
        input.nonce,
      );
    case "verify_stores":
      return verifyRuntimeStores(root, request);
    case "verify_pool":
      return verifyRuntimePool(root, client);
    case "verify_bootstrap":
      return {
        verified: true,
        ...(await verifyCommandBootstrap(
          root,
          {
            poolId: request.poolId,
            serviceUid: request.serviceUid,
            serviceGid: request.serviceGid,
            image: request.image,
          },
          client,
        )),
      };
    case "verify_activation":
      return verifyRuntimeActivation(root);
    case "activate": {
      const activation = engineActivationSchema.parse(
        await administratorFile(`${deployment}/activation.json`),
      );
      const expected = await administratorFile(`${deployment}/assessment.json`);
      await activateCommandEngine(root, activation, async () => {
        const nonce = randomUUID();
        await reassess(nonce);
        const inventory = await readCommandPoolInventory(
          "/etc/concord/runner-pool.json",
        );
        await verifyCommandPoolMarker(root, inventory, client);
        const actual = await observedAssessment(
          root,
          await administratorFile(`${deployment}/fresh-quiescence.json`),
          nonce,
        );
        if (actual.blockers.length || actual.digest !== expected.digest)
          throw Error("runtime_activation_assessment_changed");
        return actual;
      });
      return { activated: true, activationId: activation.activationId };
    }
    default:
      throw Error("runtime_operator_action_invalid");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const next = async () => {
    const value = await iterator.next();
    if (value.done || Buffer.byteLength(value.value) > 1048576)
      throw Error("runtime_operator_channel_closed");
    return JSON.parse(value.value);
  };
  try {
    await loadServiceSecrets("runner");
    const result = await runtimeTask(await next(), async (nonce) => {
      process.stdout.write(JSON.stringify({ event: "reassess", nonce }) + "\n");
      const response = await next();
      if (response.nonce !== nonce)
        throw Error("runtime_reassessment_nonce_changed");
    });
    process.stdout.write(JSON.stringify({ event: "result", result }) + "\n");
  } catch {
    console.error("pilot_runtime_task_refused");
    process.exitCode = 3;
  } finally {
    lines.close();
  }
}
