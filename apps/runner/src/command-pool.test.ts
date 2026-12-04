import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createCommandPool } from "./command-pool.js";
import { inventory } from "./command-runtime-fixtures.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

test("a quota slot is exclusive across restart and cannot be reused before verified cleanup", async () => {
  const root = await mkdtemp(join(tmpdir(), "runtime-pool-"));
  let verified = true;
  const open = () => createCommandPool(root, inventory, async () => verified);
  let pool = await open();
  try {
    expect(await pool.lease("one")).toBeNull();
    await pool.verify();
    expect((await pool.lease("one"))?.id).toBe("slot-01");
    expect(await pool.lease("two")).toBeNull();
    const script = `import {createCommandPool} from ${JSON.stringify(new URL("./command-pool.ts", import.meta.url).href)}; const pool=await createCommandPool(${JSON.stringify(root)},${JSON.stringify(inventory)},async()=>{throw Error("unexpected revalidation")}); console.log(JSON.stringify([await pool.lease("one"),await pool.lease("other")]));pool.close();`;
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--import",
          createRequire(import.meta.url).resolve("tsx"),
          "--input-type=module",
          "-e",
          script,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      child.stdout.on("data", (bytes) => {
        stdout += bytes;
      });
      child.stderr.on("data", () => {});
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 ? resolve(stdout) : reject(new Error("pool child failed")),
      );
    });
    expect(JSON.parse(output)).toMatchObject([{ id: "slot-01" }, null]);
    pool.close();
    pool = await open();
    expect((await pool.lease("one"))?.id).toBe("slot-01");
    expect(await pool.lease("two")).toBeNull();
    verified = false;
    expect(await pool.release("one")).toBe(false);
    expect(await pool.lease("two")).toBeNull();
    verified = true;
    expect(await pool.release("one")).toBe(true);
    expect((await pool.lease("two"))?.id).toBe("slot-01");
  } finally {
    pool.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("allocation intent and quota ownership commit together or neither is retained", async () => {
  const root = await mkdtemp(join(tmpdir(), "runtime-pool-atomic-"));
  const pool = await createCommandPool(root, inventory, async () => true);
  try {
    await pool.verify();
    await expect(
      pool.lease("failed", () => {
        throw new Error("intent write failed");
      }),
    ).rejects.toThrow("intent write failed");
    expect((await pool.lease("next"))?.id).toBe("slot-01");
  } finally {
    pool.close();
    await rm(root, { recursive: true, force: true });
  }
});
