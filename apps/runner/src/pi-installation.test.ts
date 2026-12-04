import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  createDatabase,
  migrateDatabase,
} from "../../../packages/database/dist/index.js";
import { createPiEngineGuard } from "./command-engine-state.js";
import { openCommandStore } from "./command-store.js";

test.skipIf(
  !process.env.TEST_DATABASE_URL || !process.env.CONCORD_WORKBENCH_IMAGE,
)(
  "fresh Pi installation binds one signed store and refuses replacement",
  async () => {
    const database = createDatabase(process.env.TEST_DATABASE_URL);
    const name = `pi_install_${crypto.randomUUID().replaceAll("-", "")}`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const image = process.env.CONCORD_WORKBENCH_IMAGE!;
    const directory = await mkdtemp(join(tmpdir(), "pi-install-"));
    const root = join(directory, "runner");
    const install = (path: string) =>
      promisify(execFile)(
        process.execPath,
        [
          fileURLToPath(
            new URL("../../../scripts/install-pi-runner.mjs", import.meta.url),
          ),
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: url.toString(),
            RUNNER_CHECKOUT_ROOT: path,
          },
        },
      );
    try {
      await database.pool.query(`CREATE DATABASE ${name}`);
      await migrateDatabase(url.toString());
      const { stdout } = await install(root);
      expect((await install(root)).stdout).toBe(stdout);
      const id = stdout.trim().split("=")[1]!;
      const guard = createPiEngineGuard(root, id, image);
      expect(await guard.activation()).toMatchObject({
        activationId: id,
        version: "pi-command-installation-v1",
      });
      await expect(
        createPiEngineGuard(root, crypto.randomUUID(), image).activation(),
      ).rejects.toThrow("pi_installation_mismatch");
      await expect(install(join(directory, "replacement"))).rejects.toThrow(
        "already bound",
      );
      const operator = createDatabase(url.toString());
      try {
        await operator.pool.query(
          "INSERT INTO job_outbox(queue,payload) VALUES('command-execute','{}')",
        );
      } finally {
        await operator.pool.end();
      }
      await expect(install(root)).rejects.toThrow("Existing command history");
      const db = await openCommandStore(root);
      try {
        const identity = {
          executionOperationId: crypto.randomUUID(),
          policyDecisionId: crypto.randomUUID(),
          commandDigest: "a".repeat(64),
        };
        await guard.admit(db, identity, () => {});
        await guard.assert(identity);
        await expect(
          guard.admit(
            db,
            { ...identity, commandDigest: "b".repeat(64) },
            () => {},
          ),
        ).rejects.toThrow("operation_conflict");
      } finally {
        db.close();
      }
    } finally {
      await database.pool.query(`DROP DATABASE IF EXISTS ${name}`);
      await database.pool.end();
      await rm(directory, { recursive: true, force: true });
    }
  },
  90_000,
);
