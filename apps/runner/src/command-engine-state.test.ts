import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import {
  admitEngineAction,
  installEngineActivation,
  requireEngineActivation,
  requirePodmanExecution,
} from "./command-engine-state.js";

const activation = {
  version: "command-engine-activation-v1" as const,
  activationId: "11111111-1111-4111-8111-111111111111",
  storeId: "22222222-2222-4222-8222-222222222222",
  journalId: "33333333-3333-4333-8333-333333333333",
  poolId: "44444444-4444-4444-8444-444444444444",
  markerId: "a".repeat(64),
  engineKind: "rootless-podman" as const,
  serviceUid: 1234,
  serviceGid: 1234,
  inventoryDigest: "b".repeat(64),
  assessmentDigest: "c".repeat(64),
};
const identity = {
  executionOperationId: "55555555-5555-4555-8555-555555555555",
  policyDecisionId: "66666666-6666-4666-8666-666666666666",
  commandDigest: "d".repeat(64),
};

test("missing or unfinished cross-store activation never admits a signed action", () => {
  const db = new DatabaseSync(":memory:");
  try {
    expect(() => requireEngineActivation(db, activation)).toThrow();
    installEngineActivation(db, activation, []);
    expect(() => requireEngineActivation(db, activation)).toThrow();
  } finally {
    db.close();
  }
});

test("historical Docker identities cannot be rebound or cleaned and admission rolls back with action failure", () => {
  const db = new DatabaseSync(":memory:");
  try {
    installEngineActivation(db, activation, [
      { ...identity, engineKind: "rootless-docker", evidence: "historical" },
    ]);
    db.prepare("UPDATE engine_activations SET state='finalized'").run();
    expect(() => requirePodmanExecution(db, activation, identity)).toThrow();
    expect(() =>
      admitEngineAction(db, activation, identity, () => {}),
    ).toThrow();
    const fresh = { ...identity, executionOperationId: crypto.randomUUID() };
    expect(() =>
      admitEngineAction(db, activation, fresh, () => {
        throw new Error("action rejected");
      }),
    ).toThrow("action rejected");
    expect(() => requirePodmanExecution(db, activation, fresh)).toThrow();
    admitEngineAction(db, activation, fresh, () => {});
    expect(() => requirePodmanExecution(db, activation, fresh)).not.toThrow();
    expect(() =>
      requirePodmanExecution(
        db,
        { ...activation, journalId: crypto.randomUUID() },
        fresh,
      ),
    ).toThrow();
    expect(() =>
      admitEngineAction(
        db,
        activation,
        { ...fresh, commandDigest: "e".repeat(64) },
        () => {},
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});
