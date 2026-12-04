import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  rename,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { launchOwnedActor } from "./owned-launch.mjs";

for (const crash of [
  "intent",
  "create-response",
  "created",
  "start-response",
  "running",
  "exited",
]) {
  test(
    `owned launch resumes the same real process after ${crash} is lost`,
    { timeout: 10000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "concord-launch-"));
      const ledger = join(root, "launch.json"),
        gate = join(root, "gate"),
        report = join(root, "report"),
        release = join(root, "release");
      let child,
        identity,
        creates = 0,
        starts = 0,
        failed = false,
        exited;
      const exists = async (path) =>
        access(path).then(
          () => true,
          () => false,
        );
      const program = `const fs=require('node:fs');process.send('waiting');const timer=setInterval(()=>{if(fs.existsSync(process.argv[1])&&fs.existsSync(process.argv[3])){clearInterval(timer);fs.appendFileSync(process.argv[2],'executed\\n');process.disconnect();}},5);`;
      const inspect = async () => ({
        identity,
        phase: (await exists(report))
          ? "exited"
          : (await exists(gate))
            ? "running"
            : "created",
        startedAt: (await exists(gate)) ? "one-start" : undefined,
      });
      const engine = {
        find: async () => (identity ? inspect() : null),
        create: async () => {
          creates++;
          child = spawn(
            process.execPath,
            ["-e", program, gate, report, release],
            { stdio: ["ignore", "ignore", "inherit", "ipc"] },
          );
          exited = once(child, "exit");
          await once(child, "message");
          const stat = await readFile(`/proc/${child.pid}/stat`, "utf8");
          identity = {
            id: String(child.pid),
            startTime: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19],
            command: program,
          };
          if (crash === "create-response" && !failed) {
            failed = true;
            throw Error("coordinator_interrupted");
          }
          return inspect();
        },
        inspect,
        verify: async (actor) => {
          assert.deepEqual(actor.identity, identity);
        },
        start: async () => {
          starts++;
          await writeFile(gate, "start");
          if (crash === "start-response" && !failed) {
            failed = true;
            throw Error("coordinator_interrupted");
          }
        },
      };
      const record = async (state) => {
        await writeFile(`${ledger}.tmp`, JSON.stringify(state));
        await rename(`${ledger}.tmp`, ledger);
        if (state.phase === crash && !failed) {
          failed = true;
          throw Error("coordinator_interrupted");
        }
        if (state.phase === "running" && crash !== "exited")
          await writeFile(release, "continue");
      };
      const intent = { name: "owned-process", sourceHash: "a".repeat(64) };
      try {
        try {
          await launchOwnedActor(intent, undefined, engine, record);
        } catch (error) {
          assert.equal(error.message, "coordinator_interrupted");
        }
        let previous = JSON.parse(await readFile(ledger, "utf8"));
        const recovered = await launchOwnedActor(
          intent,
          previous,
          engine,
          record,
        );
        if (crash === "exited") {
          assert.equal(recovered.actor.phase, "running");
          await writeFile(release, "continue");
        }
        await exited;
        if (crash === "exited" && !failed) {
          await assert.rejects(
            recovered.save({ phase: "exited" }),
            /coordinator_interrupted/,
          );
        }
        previous = JSON.parse(await readFile(ledger, "utf8"));
        const completed = await launchOwnedActor(
          intent,
          previous,
          engine,
          record,
        );
        assert.equal(completed.actor.phase, "exited");
        assert.equal(creates, 1);
        assert.equal(starts, 1);
        assert.equal(await readFile(report, "utf8"), "executed\n");
        assert.equal(failed, true);
        await assert.rejects(
          launchOwnedActor(
            { ...intent, sourceHash: "b".repeat(64) },
            previous,
            engine,
            record,
          ),
          /launch_intent_changed/,
        );
        await assert.rejects(
          launchOwnedActor(intent, undefined, engine, record),
          /launch_name_already_owned/,
        );
      } finally {
        if (child && child.exitCode === null) child.kill();
        if (exited) await exited;
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
