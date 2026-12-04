import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareAcceptanceFixture } from "./acceptance-fixture.mjs";
const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
test("fixture identities are reserved and published before any acceptance operation", async () => {
  const calls = [];
  const context = {
    installationId: id(1),
    planHash: "a".repeat(64),
    sourceHash: "b".repeat(64),
    poolId: id(2),
    fixtureId: id(3),
    deploymentDir: "/etc/concord/deployments/concord-pilot",
    plan: {
      account: { uid: 999, gid: 999 },
      deployment: { docker: { endpoint: "unix:///run/docker.sock" } },
    },
    receipts: {
      "stage:stores": {
        receipt: {
          database: { name: "concord", oid: "100", system_identifier: "200" },
        },
      },
      "stage:images": {
        receipt: {
          loaded: { runner: { id: `sha256:${"c".repeat(64)}` } },
          configHash: "d".repeat(64),
        },
      },
    },
  };
  const allocation = {
    fixtureId: id(3),
    physicalOperationIds: Array.from({ length: 64 }, (_, i) => id(i + 10)),
    browser: {
      desktop: { operationId: id(100), workspaceId: id(101) },
      narrow: { operationId: id(102), workspaceId: id(103) },
    },
    fixtureRoot: "/var/lib/concord/acceptance/work",
    reportRoot: "/var/lib/concord/acceptance/reports",
  };
  await prepareAcceptanceFixture(context, async (kind, data) => {
    calls.push([kind, data]);
    if (kind === "fixture-prepare") return allocation;
    if (kind === "fixture-publish")
      return {
        fixture: data.fixture,
        fixturePath: "/etc/concord/deployments/concord-pilot/fixtures/browser",
        physicalFixturePath:
          "/etc/concord/deployments/concord-pilot/fixtures/physical",
      };
    throw Error(`unexpected:${kind}`);
  });
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ["fixture-prepare", "fixture-publish"],
  );
  assert.equal(context.receipts.fixture.operations.length, 66);
  assert.equal(
    context.receipts.fixture.credentials.administrator,
    "/etc/concord/deployments/concord-pilot/credentials/administrator",
  );
  assert.equal(
    context.receipts.physical.environment.CONCORD_PHYSICAL_ACCEPTANCE,
    undefined,
  );
});
