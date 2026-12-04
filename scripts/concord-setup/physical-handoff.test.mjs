import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

test(
  "a waiting physical process survives coordinator interruption and execs with the same identity and fixture-local artifact storage",
  { timeout: 10000 },
  async () => {
    const root = await mkdtemp(join(process.cwd(), ".concord-owner-"));
    const installation = "11111111-1111-4111-8111-111111111111",
      fixture = "22222222-2222-4222-8222-222222222222";
    const entrypoint = new URL("./physical-entrypoint.mjs", import.meta.url)
      .href;
    const program = `import {readProcessIdentity} from ${JSON.stringify(entrypoint)}; console.log(JSON.stringify({identity:await readProcessIdentity(),storage:process.env.CONCORD_ARTIFACT_DIR===${JSON.stringify(join(root, "artifacts"))},extra:Boolean(process.env.DATABASE_URL||process.env.PROVISIONING_FORGEJO_TOKEN),physical:process.env.CONCORD_PHYSICAL_ACCEPTANCE}));`;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { waitAndExec, waitForRootPublication } from ${JSON.stringify(entrypoint)};
    await waitAndExec({directory:${JSON.stringify(root)},name:'physical-${fixture}.json',arguments:['--input-type=module','-e',${JSON.stringify(program)}]}, {
      publication:(directory,name)=>waitForRootPublication(directory,name,10,process.getuid()),
      emergency:async()=>0,
    });
  `,
      ],
      {
        env: {
          CONCORD_ARTIFACT_DIR: join(root, "artifacts"),
          PATH: "/usr/bin:/bin",
          CONCORD_INSTALLATION_ID: installation,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    const exited = once(child, "exit");
    try {
      const initial = JSON.parse((await lines.next()).value);
      assert.equal(initial.identity.pid, child.pid);
      // Persist the owner's identity, then lose the first coordinator before its gate write.
      await writeFile(
        join(root, "journal.json"),
        JSON.stringify(initial.identity),
        { mode: 0o600 },
      );
      // Match the production atomic publication, never expose a partially written gate.
      const recovery = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      import {readFile,writeFile,rename} from 'node:fs/promises';
      const owner=JSON.parse(await readFile(${JSON.stringify(join(root, "journal.json"))},'utf8'));
      const target=${JSON.stringify(join(root, `physical-${fixture}.json`))};
      await writeFile(target+'.pending',JSON.stringify({version:'concord-physical-owner-v1',installationId:'${installation}',fixtureId:'${fixture}',owner}),{mode:0o600,flag:'wx'});
      await rename(target+'.pending',target);
    `,
        ],
        { stdio: "ignore" },
      );
      assert.deepEqual(await once(recovery, "exit"), [0, null]);
      const completed = JSON.parse((await lines.next()).value);
      assert.deepEqual(completed, {
        identity: initial.identity,
        storage: true,
        extra: false,
        physical: "1",
      });
      assert.deepEqual(await exited, [0, null]);
    } finally {
      if (child.exitCode === null) child.kill();
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);
