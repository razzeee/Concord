import { digest } from "./plan.mjs";
import { parsePilotFixture } from "../../tests/fixtures/concord-pilot.mjs";

export async function prepareAcceptanceFixture(context, request) {
  const allocation = await request("fixture-prepare", {});
  const fixtureId =
    context.acceptanceId ?? context.fixtureId ?? context.identities?.fixtureId;
  if (allocation.fixtureId !== fixtureId)
    throw Error("acceptance_fixture_lineage_changed");
  const database = context.receipts?.["stage:stores"]?.receipt?.database;
  const images = context.receipts?.["stage:images"]?.receipt;
  if (!database || !images?.configHash)
    throw Error("acceptance_fixture_inputs_missing");
  const browser = allocation.browser;
  const operations = [
    ...allocation.physicalOperationIds,
    browser.desktop.operationId,
    browser.narrow.operationId,
  ];
  const fixture = parsePilotFixture({
    version: "concord-pilot-fixture-v1",
    installationId: context.installationId,
    planHash: context.planHash,
    poolId: context.poolId ?? context.identities.poolId,
    fixtureId,
    origin: "http://127.0.0.1:14180",
    databaseIdentity: {
      database: database.name,
      oid: database.oid,
      systemIdentifier: database.system_identifier,
    },
    imagesHash: digest(images.loaded),
    configHash: images.configHash,
    credentials: Object.fromEntries(
      ["administrator", "reviewer", "transport"].map((name) => [
        name,
        `${context.deploymentDir}/credentials/${name}`,
      ]),
    ),
    workspaces: [browser.desktop.workspaceId, browser.narrow.workspaceId],
    repositories: [],
    operations,
    transport: { origin: "http://127.0.0.1:14103", operationIds: operations },
    scopes: {
      physical: { operationIds: allocation.physicalOperationIds },
      browser,
    },
    cleanup: [],
  });
  const published = await request("fixture-publish", { fixture });
  if (digest(published.fixture) !== digest(fixture))
    throw Error("acceptance_fixture_publication_changed");
  const uid = context.plan.account.uid,
    gid = context.plan.account.gid;
  context.receipts.fixture = fixture;
  context.fixtureId = fixtureId;
  context.identities ??= {};
  context.identities.fixtureId = fixtureId;
  context.receipts.fixturePath = published.fixturePath;
  context.receipts.scope = fixture.scopes;
  context.receipts.operations = operations;
  context.receipts.physical = {
    endpoint: context.plan.deployment.docker.endpoint,
    image: images.loaded.runner.id,
    uid,
    gid,
    network: `${context.plan.deployment.project}_default`,
    fixtureRoot: allocation.fixtureRoot,
    fixtureFile: published.physicalFixturePath,
    reportPath: `${allocation.fixtureRoot}/physical-report.json`,
    cleanupReceipt: `${allocation.fixtureRoot}/physical-cleanup.json`,
    environment: {
      CONCORD_ARTIFACT_DIR: `${allocation.fixtureRoot}/artifacts`,
      RUNNER_CHECKOUT_ROOT: "/srv/concord-runner",
      RUNNER_SOURCE_ROOT: "/srv/concord-runner/command-sources",
      RUNNER_WORKSPACE_ROOT: "/srv/concord-workspaces",
      RUNNER_POOL_CONFIG: "/etc/concord/runner-pool.json",
      RUNNER_ROOTLESS_SOCKET: `/run/user/${uid}/podman/podman.sock`,
      RUNNER_ISOLATION_POOL_ID: fixture.poolId,
      CONCORD_SOURCE_STORE_ID:
        context.sourceStoreId ?? context.identities?.sourceStoreId,
      RUNNER_COMMAND_IMAGE: images.images?.commandImage,
    },
    mounts: [
      {
        source: "/srv/concord-runner",
        target: "/srv/concord-runner",
        readonly: false,
      },
      {
        source: "/srv/concord-runner/command-sources",
        target: "/srv/concord-runner/command-sources",
        readonly: false,
      },
      {
        source: "/srv/concord-workspaces",
        target: "/srv/concord-workspaces",
        readonly: false,
      },
      {
        source: "/etc/concord/runner-pool.json",
        target: "/etc/concord/runner-pool.json",
        readonly: true,
      },
      {
        source: `/run/user/${uid}/podman/podman.sock`,
        target: `/run/user/${uid}/podman/podman.sock`,
        readonly: false,
      },
      {
        source: `${context.deploymentDir}/maintenance`,
        target: `${context.deploymentDir}/maintenance`,
        readonly: true,
      },
    ],
  };
  context.receipts.browser = {
    endpoint: context.plan.deployment.docker.endpoint,
    image: images.loaded.browser?.id,
    uid: context.plan.host?.operator?.uid,
    gid: context.plan.host?.operator?.gid,
    fixturePath: published.fixturePath,
    reportPath: `${allocation.reportRoot}/browser-report.json`,
    forgejoOrigin: "http://127.0.0.1:13000",
    repositoryOrigin: "http://forgejo:3000",
    origin: fixture.origin,
    transportOrigin: fixture.transport.origin,
  };
  return fixture;
}
