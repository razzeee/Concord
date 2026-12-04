import { test } from "node:test";
import assert from "node:assert/strict";
import { coordinate } from "./coordinator.mjs";
import { planInstallation, digest } from "./plan.mjs";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { bootstrapCommand } from "./bootstrap.mjs";
const statusInvocation = (planHash) =>
  bootstrapCommand("/retained/helper", "a".repeat(64), planHash, {
    operation: "status",
    sequence: 0,
    plan_hash: planHash,
  });

test("blocked plans and noninteractive input never reach privileged apply", async () => {
  const plan = planInstallation({ os: "fedora", cpus: 2 }, null, {
    manifest: [],
    commit: "a".repeat(40),
  });
  const calls = [];
  const dependencies = {
    loadPlan: async () => ({ planHash: digest(plan), plan }),
    preview: () => {},
    confirm: async () => {
      calls.push("confirm");
      return true;
    },
    invoke: async () => {
      calls.push("invoke");
      return {};
    },
    source: async () => plan.source,
  };
  await assert.rejects(
    coordinate({ action: "apply", planPath: "/plan.json" }, dependencies),
    /plan_not_executable/,
  );
  assert.deepEqual(calls, []);
});

test("resume confirms the root-owned unchanged plan and never rebuilds a new plan", async () => {
  const plan = {
    source: { helperDigest: "a".repeat(64) },
    fixture: { retained: true },
  };
  const planHash = digest(plan);
  const calls = [];
  const dependencies = {
    status: async () => ({
      planHash,
      plan,
      state: { next: 4 },
      invocation: statusInvocation(planHash),
    }),
    preview: (value) => calls.push(["preview", value.state.next]),
    confirm: async (phrase) => {
      calls.push(["confirm", phrase]);
      return true;
    },
    invoke: async (action, payload, invocation) => {
      assert.notEqual(
        invocation.requestDigest,
        statusInvocation(planHash).requestDigest,
      );
      calls.push([action, payload]);
      return { installed: false };
    },
  };
  assert.deepEqual(await coordinate({ action: "resume" }, dependencies), {
    installed: false,
  });
  assert.deepEqual(calls[0], ["preview", 4]);
  assert.deepEqual(calls[1], ["confirm", `apply concord-pilot ${planHash}`]);
  assert.equal(calls[2][0], "resume");
  assert.equal(calls[2][1].plan_hash, planHash);
});

test("ready verification does not confirm or mutate; acceptance verification does", async () => {
  const calls = [];
  const status = {
    planHash: digest({}),
    plan: {},
    state: { next: 19 },
    invocation: statusInvocation(digest({})),
  };
  const dependencies = {
    status: async () => status,
    preview: () => {},
    confirm: async () => {
      calls.push("confirm");
      return false;
    },
    invoke: async (action, payload) => {
      calls.push([action, payload.level]);
      return { ready: false };
    },
  };
  assert.deepEqual(
    await coordinate({ action: "verify", level: "ready" }, dependencies),
    { ready: false },
  );
  assert.deepEqual(calls, [["verify", "ready"]]);
  await assert.rejects(
    coordinate({ action: "verify", level: "acceptance" }, dependencies),
    /confirmation_declined/,
  );
  assert.deepEqual(calls, [["verify", "ready"], "confirm"]);
});

test("clearing a stop requires its explicit current generation in the confirmed request", async () => {
  const plan = {},
    planHash = digest(plan),
    calls = [];
  const status = {
    plan,
    planHash,
    state: { emergency: { active: true, generation: 7 } },
    invocation: statusInvocation(planHash),
  };
  const dependencies = {
    status: async () => status,
    preview: () => {},
    confirm: async (phrase) => {
      calls.push(phrase);
      return true;
    },
    invoke: async (action, payload, invocation) => {
      assert.equal(action, "resume");
      assert.equal(payload.stop_generation, 7);
      assert.equal(
        invocation.requestDigest,
        digest({ operation: "resume", sequence: 0, ...payload }),
      );
      return { ok: true };
    },
  };
  await assert.rejects(
    coordinate({ action: "resume" }, dependencies),
    /emergency_clear_confirmation_required/,
  );
  await assert.rejects(
    coordinate({ action: "resume", stopGeneration: 6 }, dependencies),
    /emergency_generation_changed/,
  );
  assert.deepEqual(calls, []);
  assert.equal(
    (await coordinate({ action: "resume", stopGeneration: 7 }, dependencies))
      .ok,
    true,
  );
  assert.deepEqual(calls, [`apply concord-pilot ${planHash} clear-stop 7`]);
});

test("public entrypoint preserves the wizard library byte for byte and delegates only authored stages", async () => {
  const root = new URL("../../", import.meta.url).pathname;
  const before = execFileSync(
    "/usr/bin/git",
    ["show", "HEAD:scripts/setup-runner-host.sh"],
    { cwd: root, encoding: "utf8" },
  );
  const after = await readFile(
    new URL("../setup-runner-host.sh", import.meta.url),
    "utf8",
  );
  const marker = "# STAGES: author this section.";
  assert.equal(
    after.slice(0, after.indexOf(marker)),
    before.slice(0, before.indexOf(marker)),
  );
  assert.match(
    after.slice(after.indexOf(marker)),
    /exec node "\$script_dir\/concord-setup\.mjs" "\$@"/,
  );
  assert.doesNotMatch(
    after.slice(after.indexOf(marker)),
    /doctor_command|write_env|gate /,
  );
});
