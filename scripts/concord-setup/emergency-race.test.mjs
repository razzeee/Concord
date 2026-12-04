import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createDockerSession } from "./docker-session.mjs";
import { serviceTask, containerConfiguration } from "./pilot-service.mjs";
import {
  assertEmergencyOpen,
  readEmergency,
  guardedStart,
} from "./emergency-gate.mjs";
import { createMaintenanceController } from "./maintenance-controller.mjs";
import { withMaintenanceAdmission } from "../../packages/commands/dist/runtime-maintenance.js";

const id = "11111111-1111-4111-8111-111111111111";
async function scope() {
  const root = await mkdtemp(join(tmpdir(), "concord-stop-"));
  const gate = join(root, "emergency");
  await mkdir(gate);
  await writeFile(
    join(gate, "scope.json"),
    JSON.stringify({ version: "concord-emergency-v1", installationId: id }),
    { mode: 0o644 },
  );
  return {
    root,
    gate,
    check: (generation) =>
      assertEmergencyOpen(gate, id, generation, process.getuid()),
  };
}

test(
  "a monitor using a stale manifest stops remaining verified actors and replacement cannot reopen",
  { timeout: 10000 },
  async () => {
    const { root, gate, check } = await scope();
    const child = spawn("/bin/sleep", ["30"]);
    const exited = once(child, "exit");
    const rows = [
      "postgres",
      "forgejo",
      "api",
      "worker",
      "runner",
      "web",
      "command-transport",
    ].map((service, index) => ({
      Id: String(index + 1).repeat(64),
      Image: `sha256:${"a".repeat(64)}`,
      Config: {
        User: "1000:1000",
        Cmd: ["fixed"],
        Entrypoint: [],
        Env: [],
        Labels: {
          "com.docker.compose.project": "concord-pilot",
          "com.docker.compose.service": service,
          "concord.installation": id,
        },
      },
      HostConfig: { Privileged: false, RestartPolicy: { Name: "no" } },
      Mounts: [],
      State: {
        Running: service === "api",
        Pid: service === "api" ? child.pid : 0,
        Status: service === "api" ? "running" : "created",
      },
    }));
    const control = () => ({
      version: "concord-service-control-v1",
      installationId: id,
      sourceHash: "b".repeat(64),
      endpoint: "unix:///fixture",
      daemonId: "owned",
      containers: rows.map((row) => ({
        id: row.Id,
        image: row.Image,
        user: row.Config.User,
        service: row.Config.Labels["com.docker.compose.service"],
        configurationHash: containerConfiguration(row),
      })),
    });
    const old = structuredClone(control()),
      events = [];
    let monitorResult,
      starts = 0;
    const run = async (args) => {
      if (args.includes("info")) return JSON.stringify({ ID: "owned" });
      if (args.includes("ls")) {
        const filter = args.find((value) => value.startsWith("id="));
        return rows
          .filter((row) => !filter || row.Id === filter.slice(3))
          .map((row) => row.Id)
          .join("\n");
      }
      if (args.includes("inspect"))
        return JSON.stringify(
          rows.filter((row) =>
            args.slice(args.indexOf("inspect") + 1).includes(row.Id),
          ),
        );
      if (args.includes("stop")) {
        for (const row of rows.filter((row) => args.includes(row.Id))) {
          if (row.State.Pid === child.pid) {
            child.kill();
            await exited;
          }
          row.State.Running = false;
          row.State.Pid = 0;
        }
        return "";
      }
      if (args.includes("start")) {
        starts++;
        throw Error("must_not_start");
      }
      if (args.includes("compose") && args.includes("create")) {
        assert.equal(
          JSON.parse(await readFile(join(root, "intent.json"), "utf8"))
            .containers.length,
          rows.length,
        );
        events.push("create");
        rows.find(
          (row) => row.Config.Labels["com.docker.compose.service"] === "worker",
        ).Id = "c".repeat(64);
        rows.find(
          (row) =>
            row.Config.Labels["com.docker.compose.service"] ===
            "command-transport",
        ).Id = "d".repeat(64);
        // The monitor captured the old manifest, while create has installed new IDs.
        await writeFile(join(gate, "stop-00000000000000000001"), "", {
          mode: 0o600,
        });
        monitorResult = await serviceTask(old, "stop", { run });
        events.push("monitor");
        return "";
      }
      throw Error("unexpected_engine_action");
    };
    const session = createDockerSession(
      {
        endpoint: "unix:///fixture",
        daemonId: "owned",
        project: "concord-pilot",
        installationId: id,
        snapshotRoot: "/snapshot",
        deploymentDir: root,
      },
      {
        run,
        emergency: check,
        retireActor: async () => ({ retired: true }),
        beginOperation: async () => ({ recorded: true }),
        completeOperation: async () => ({ completed: true }),
        beginReplacement: async () => {
          events.push("intent");
          await writeFile(join(root, "intent.json"), JSON.stringify(control()));
          return { key: "owned" };
        },
        finishReplacement: async (key) => {
          assert.equal(key, "owned");
          events.push("publish");
          await writeFile(
            join(root, "manifest.json"),
            JSON.stringify(control()),
          );
        },
      },
    );
    try {
      await assert.rejects(
        session.configureTransport(),
        /emergency_stop_active/,
      );
      assert.deepEqual(events, ["intent", "create", "monitor", "publish"]);
      assert.equal(monitorResult.missing.length, 2);
      assert.equal(monitorResult.stopped.length, rows.length - 2);
      assert.equal(monitorResult.ok, false);
      assert.notEqual(child.signalCode, null);
      await assert.rejects(
        session.startServices(["worker", "command-transport"]),
        /emergency_stop_active/,
      );
      const maintenance = createMaintenanceController(
        { installationId: id, poolId: id },
        {
          emergency: check,
          application: async () => {
            throw Error("normal_state_must_not_be_opened");
          },
          docker: session,
          publish: async () => {
            throw Error("must_not_publish_normal");
          },
        },
      );
      await assert.rejects(
        maintenance({ phase: "normal", fixtureId: id }),
        /emergency_stop_active/,
      );
      assert.equal(starts, 0);
      await writeFile(join(gate, "stop-00000000000000000002"), "");
      await writeFile(
        join(gate, "clear-00000000000000000001"),
        JSON.stringify({ installationId: id, generation: 1 }),
      );
      assert.equal(
        (await readEmergency(gate, id, process.getuid())).active,
        true,
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "an emergency between start dispatch and its reply stops the newly started real process",
  { timeout: 10000 },
  async () => {
    const { root, gate, check } = await scope();
    let child, exited;
    try {
      await assert.rejects(
        guardedStart(
          check,
          async () => {
            child = spawn("/bin/sleep", ["30"]);
            exited = once(child, "exit");
            await writeFile(join(gate, "stop-00000000000000000001"), "");
            return child;
          },
          async (process) => {
            process.kill();
            await exited;
          },
        ),
        /emergency_stop_active/,
      );
      assert.notEqual(child.signalCode, null);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill();
      if (exited) await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("runtime admission reads the durable stop intent even while its maintenance phase remains normal", async () => {
  const { root, gate } = await scope();
  let admissions = 0;
  try {
    await writeFile(join(root, "admission.lock"), "", { mode: 0o644 });
    const options = {
      root,
      installationId: id,
      poolId: id,
      trustedUid: process.getuid(),
      readState: async () => ({
        version: "concord-maintenance-v1",
        installationId: id,
        poolId: id,
        generation: 1,
        phase: "normal",
        owner: null,
        operations: [],
      }),
    };
    await withMaintenanceAdmission(options, id, async () => {
      admissions++;
    });
    await writeFile(join(gate, "stop-00000000000000000001"), "");
    await assert.rejects(
      withMaintenanceAdmission(options, id, async () => {
        admissions++;
      }),
      /emergency_stop_active/,
    );
    assert.equal(admissions, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
