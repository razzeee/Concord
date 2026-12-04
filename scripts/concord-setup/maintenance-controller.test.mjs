import { test } from "node:test";
import assert from "node:assert/strict";
import { createMaintenanceController } from "./maintenance-controller.mjs";

const installationId = "11111111-1111-4111-8111-111111111111";
const fixtureId = "22222222-2222-4222-8222-222222222222";
test("maintenance drains admitted work before stopping writers and never restores an unreclaimed fixture", async () => {
  const events = [];
  let state = {
    id: installationId,
    generation: 3,
    phase: "normal",
    owner: null,
    drainOperations: [],
  };
  let unsettled = true;
  const controller = createMaintenanceController(
    { installationId, poolId: installationId },
    {
      emergency: async () => 0,
      application: async (data) => {
        events.push(`db:${data.action}:${data.transition?.phase ?? ""}`);
        if (data.action === "maintenance-state") return { state, unsettled };
        state = {
          ...state,
          ...data.transition,
          generation: state.generation + 1,
        };
        return state;
      },
      docker: {
        stopServices: async (services) => {
          events.push(`stop:${services.join(",")}`);
          return services.map((service, index) => ({
            id: String(index + 1).repeat(64),
            service,
            pid: 0,
            running: false,
            finishedAt: "2026-09-10T00:00:00Z",
          }));
        },
      },
      publish: async (data) => {
        events.push(`root:${data.state.phase}`);
        return data.state;
      },
      wait: async () => {
        events.push("wait");
        unsettled = false;
      },
    },
  );
  const drained = await controller({ phase: "draining", fixtureId });
  assert.equal(drained.phase, "draining");
  assert.ok(
    events.indexOf("wait") <
      events.indexOf("stop:api,worker,runner,command-transport"),
  );
  assert.equal(events.includes("stop:web,command-transport"), false);
  assert.ok(events.indexOf("root:draining") < events.indexOf("wait"));
  await assert.rejects(
    controller({ phase: "restoring", fixtureId, owner: null }),
    /maintenance_cleanup_unverified/,
  );
  assert.equal(events.includes("root:restoring"), false);
});

test("physical ownership is published with its host mapping and normal ingress follows verified runner restoration", async () => {
  const owner = {
    bootId: installationId,
    pid: 1,
    startTime: "10",
    pidNamespace: "20",
  };
  const host = { pid: 4200, startTime: "10", pidNamespace: "20" };
  const events = [];
  let state = {
    id: installationId,
    generation: 4,
    phase: "draining",
    owner: null,
    drainOperations: [],
  };
  const controller = createMaintenanceController(
    { installationId, poolId: installationId },
    {
      emergency: async () => 0,
      application: async (data) => {
        if (data.action === "maintenance-state")
          return { state, unsettled: false };
        events.push(`db:${data.transition.phase}`);
        state = {
          ...state,
          ...data.transition,
          generation: state.generation + 1,
        };
        return state;
      },
      docker: {
        startServices: async (services) => {
          events.push(`start:${services.join(",")}`);
        },
        verifyRunner: async () => {
          events.push("runner-ready");
          return { ready: true };
        },
        verifyReady: async () => ({ ready: true }),
      },
      publish: async (data) => {
        events.push(`root:${data.state.phase}`);
        if (data.state.phase === "physical") assert.deepEqual(data.host, host);
        return data.state;
      },
    },
  );
  await controller({
    phase: "physical",
    fixtureId,
    owner,
    host,
    operations: [fixtureId],
  });
  await controller({
    phase: "restoring",
    fixtureId,
    owner,
    cleanup: {
      fixtureId,
      state: "verified",
      sourceCleanup: "completed",
      workspaceCleanup: "completed",
    },
  });
  await controller({ phase: "normal", fixtureId });
  assert.ok(events.indexOf("root:restoring") < events.indexOf("start:runner"));
  assert.ok(events.indexOf("runner-ready") < events.indexOf("db:normal"));
  assert.ok(
    events.indexOf("root:normal") < events.indexOf("start:api,worker,web"),
  );
});

test("normal-state recovery refreshes startup publication and starts the runner before reopening application services", async () => {
  const events = [];
  const controller = createMaintenanceController(
    { installationId, poolId: installationId },
    {
      emergency: async () => 0,
      application: async (data) => {
        assert.equal(data.action, "maintenance-state");
        return {
          state: {
            id: installationId,
            generation: 7,
            phase: "normal",
            owner: null,
            drainOperations: [],
          },
          unsettled: false,
        };
      },
      publish: async (data) => {
        events.push("publication");
        return data.state;
      },
      docker: {
        startServices: async (services) => {
          events.push(`start:${services.join(",")}`);
        },
        verifyRunner: async () => {
          events.push("capabilities");
          return { ready: true };
        },
        verifyReady: async () => ({ ready: true }),
      },
    },
  );
  await controller({ phase: "normal", fixtureId });
  assert.ok(events.indexOf("publication") < events.indexOf("start:runner"));
  assert.ok(
    events.indexOf("capabilities") < events.indexOf("start:api,worker,web"),
  );
});
