import { test } from "node:test";
import { fixtureBucketPrefixes } from "../../tests/fixtures/concord-pilot.mjs";
import assert from "node:assert/strict";
import {
  parsePilotFixture,
  commandAcceptanceCredentials,
} from "../../tests/fixtures/concord-pilot.mjs";

test("retained fixture rejects unknown cleanup/transport scope and contains only credential references", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const desktopWorkspace = "22222222-2222-4222-8222-222222222222",
    narrowWorkspace = "33333333-3333-4333-8333-333333333333",
    physicalOperation = id,
    desktopOperation = "44444444-4444-4444-8444-444444444444",
    narrowOperation = "55555555-5555-4555-8555-555555555555";
  const fixture = {
    version: "concord-pilot-fixture-v1",
    installationId: id,
    planHash: "a".repeat(64),
    poolId: id,
    fixtureId: id,
    origin: "http://127.0.0.1:14180",
    databaseIdentity: { database: "concord", oid: "1", systemIdentifier: "2" },
    imagesHash: "b".repeat(64),
    configHash: "c".repeat(64),
    credentials: {
      administrator: "/etc/concord/deployments/concord-pilot/admin",
      reviewer: "/etc/concord/deployments/concord-pilot/reviewer",
      transport: "/etc/concord/deployments/concord-pilot/transport",
    },
    workspaces: [desktopWorkspace, narrowWorkspace],
    repositories: [],
    operations: [physicalOperation, desktopOperation, narrowOperation],
    transport: {
      origin: "http://127.0.0.1:14103",
      operationIds: [physicalOperation, desktopOperation, narrowOperation],
    },
    cleanup: [],
    scopes: {
      physical: { operationIds: [physicalOperation] },
      browser: {
        desktop: {
          operationId: desktopOperation,
          workspaceId: desktopWorkspace,
        },
        narrow: { operationId: narrowOperation, workspaceId: narrowWorkspace },
      },
    },
  };
  assert.equal(parsePilotFixture(fixture), fixture);
  const legacy = {
    ...fixture,
    bucketPrefixes: fixtureBucketPrefixes(
      [physicalOperation],
      [desktopWorkspace, narrowWorkspace],
    ),
    sharedProbeKey: `runtime-probes/${id}`,
  };
  assert.equal(parsePilotFixture(legacy), legacy);
  assert.throws(
    () =>
      parsePilotFixture({ ...fixture, sharedProbeKey: legacy.sharedProbeKey }),
    /pilot_fixture_invalid/,
  );
  assert.throws(
    () =>
      parsePilotFixture({ ...legacy, bucketPrefixes: [`acceptance/${id}/`] }),
    /pilot_bucket_scope_invalid/,
  );
  assert.throws(() =>
    parsePilotFixture({ ...fixture, password: "not-allowed" }),
  );
  assert.throws(() => parsePilotFixture({ ...fixture, operations: [] }));
  assert.throws(() =>
    parsePilotFixture({
      ...fixture,
      credentials: { ...fixture.credentials, reviewer: "/tmp/untrusted" },
    }),
  );
});

test("existing disposable browser workflow keeps its credential contract; distinct reviewer password is honored", async () => {
  const credentials = await commandAcceptanceCredentials({
    BOOTSTRAP_EMAIL: "owner",
    MEMBER_EMAIL: "reviewer",
    BOOTSTRAP_PASSWORD: "owner-password",
    MEMBER_PASSWORD: "reviewer-password",
  });
  assert.equal(credentials.reviewerPassword, "reviewer-password");
  assert.equal(credentials.password, "owner-password");
});
