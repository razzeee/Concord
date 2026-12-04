export type PilotBrowserScope = { operationId: string; workspaceId: string };
export type PilotBrowserCase = PilotBrowserScope & {
  name: "desktop" | "narrow";
};
export type PilotFixture = {
  version: "concord-pilot-fixture-v1";
  installationId: string;
  planHash: string;
  poolId: string;
  fixtureId: string;
  origin: string;
  databaseIdentity: { database: string; oid: string; systemIdentifier: string };
  imagesHash: string;
  configHash: string;
  credentials: { administrator: string; reviewer: string; transport: string };
  workspaces: string[];
  repositories: string[];
  operations: string[];
  bucketPrefixes?: string[];
  sharedProbeKey?: string;
  transport: { origin: string; operationIds: string[] };
  cleanup: { operationId: string; workspace: string; source: string }[];
  scopes?: {
    physical: { operationIds: string[] };
    browser: { desktop: PilotBrowserScope; narrow: PilotBrowserScope };
  };
};
export declare function parsePilotFixture(value: unknown): PilotFixture;
export declare function physicalObjectPrefix(operationId: string): string;
export declare function fixtureBucketPrefixes(
  operations: string[],
  workspaces: string[],
): string[];
export declare function acceptanceOperationScope(
  fixture: PilotFixture,
  level: "physical",
): string[];
export declare function acceptanceOperationScope(
  fixture: PilotFixture,
  level: "browser",
): PilotBrowserCase[];
export declare function verifyFixtureCleanup(
  fixture: PilotFixture,
  cleanup: unknown,
): unknown;
export declare function readProtectedJson(path: string): Promise<unknown>;
export declare function commandAcceptanceCredentials(
  environment?: NodeJS.ProcessEnv,
): Promise<{
  requester?: string;
  reviewer?: string;
  password?: string;
  reviewerPassword?: string;
}>;
