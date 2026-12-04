import { test } from "node:test";
import assert from "node:assert/strict";
import { executeStage, imagesFromBuild } from "./deployment-stage.mjs";
import { providerOperations, provisionForgejo } from "./providers.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const context = () => ({
  installationId: id,
  sourceHash: "a".repeat(64),
  snapshotRoot: "/snapshot",
  deploymentDir: "/deployment",
  plan: { version: "concord-install-plan-v1" },
  receipts: {},
});

test("secret stage generates each value once and resumes from the verified stage receipt", async () => {
  const calls = [];
  const rpc = async (kind, data) => {
    calls.push([kind, data]);
    if (kind === "read-secret") return undefined;
    if (kind === "effect") return { key: data.key, phase: data.phase };
    if (kind === "secret") return { name: data.name };
    throw Error(`unexpected_${kind}`);
  };
  const input = context();
  const first = await executeStage(input, "secrets", rpc);
  assert.equal(first.stage, "secrets");
  assert.equal(calls.filter(([kind]) => kind === "secret").length, 9);
  const count = calls.length;
  const second = await executeStage(input, "secrets", rpc);
  assert.deepEqual(second.receipt, first.receipt);
  assert.equal(calls.length, count);
});

test("provider bootstrap sends fixed Forgejo CLI forms without credentials in argv", async () => {
  const requests = [];
  const result = await provisionForgejo(
    { installationId: id, deploymentDir: "/deployment" },
    async (kind, data) => {
      requests.push([kind, data]);
      return { accountId: 42, username: "concord-provider", tokenStored: true };
    },
  );
  assert.deepEqual(result, {
    accountId: 42,
    username: "concord-provider",
    tokenStored: true,
  });
  const request = requests[0][1];
  assert.deepEqual(request.userCommand, providerOperations.forgejo.createUser);
  assert.deepEqual(
    request.tokenCommand,
    providerOperations.forgejo.accessToken,
  );
  assert.ok(request.tokenCommand.includes("--raw"));
  assert.ok(request.tokenCommand.includes("read:user,write:repository"));
  assert.ok(
    requests.every(
      ([, data]) => !JSON.stringify(data).includes("owner-password"),
    ),
  );
});

test("blocked retained acceptance never receives a verified stage receipt", async () => {
  const input = {
    ...context(),
    identities: {},
    effects: {},
    mode: "resume",
    verifyOnly: true,
  };
  input.plan.fixture = { retained: true };
  input.receipts = {
    operations: [id],
    scope: { physical: { operationIds: [id] } },
  };
  const calls = [];
  await assert.rejects(
    executeStage(input, "physical_acceptance", async (kind, data) => {
      calls.push([kind, data]);
      if (kind === "effect") return { key: data.key, phase: data.phase };
      throw Error(`unexpected_${kind}`);
    }),
    /retained_acceptance_unverified/,
  );
  assert.equal(
    calls.some(
      ([kind, data]) => kind === "effect" && data.phase === "verified",
    ),
    false,
  );
});

test("a new acceptance invocation cannot reuse the installation acceptance receipt", async () => {
  const input = {
    ...context(),
    mode: "acceptance",
    acceptanceId: "22222222-2222-4222-8222-222222222222",
    verifyOnly: false,
  };
  input.receipts["stage:physical_acceptance"] = {
    phase: "verified",
    receipt: { status: "passed", fixtureId: id },
  };
  await assert.rejects(
    executeStage(input, "physical_acceptance", async (kind) => {
      if (kind === "fixture-prepare") throw Error("new_fixture_requested");
      if (kind === "effect") return { recorded: true };
      throw Error(`unexpected_${kind}`);
    }),
    /new_fixture_requested/,
  );
});

test("deployment resolves the command digest from the native archive receipt envelope", () => {
  const command = `localhost/concord-pilot/command@sha256:${"c".repeat(64)}`;
  const input = context();
  input.plan.qualification = {
    images: Object.fromEntries(
      ["postgres", "forgejo"].map((role) => [
        role,
        `${role}@sha256:${"d".repeat(64)}`,
      ]),
    ),
  };
  const built = {
    version: "concord-image-receipt-v1",
    archives: { command: { reference: command } },
  };
  const loaded = Object.fromEntries(
    ["api", "worker", "runner", "web"].map((role) => [
      role,
      { reference: `sha256:${"e".repeat(64)}` },
    ]),
  );
  assert.equal(imagesFromBuild(input, built, loaded).commandImage, command);
});
