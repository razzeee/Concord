import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRunnerTransport } from "../../tests/fixtures/command-runner-proxy.mjs";
import { createMaintenanceController } from "./maintenance-controller.mjs";

test(
  "maintenance leaves the transport alive until its admitted HTTP request settles",
  { timeout: 10000 },
  async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    let finish, admitted;
    const received = new Promise((resolve) => {
      admitted = resolve;
    });
    const upstream = createServer((_request, response) => {
      finish = () => response.end("completed");
      admitted();
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const transport = createRunnerTransport({
      target: `http://127.0.0.1:${upstream.address().port}`,
      token: "test",
      fixtureId: id,
      operationIds: [id],
    });
    transport.listen(0, "127.0.0.1");
    await once(transport, "listening");
    let settled = false;
    const pending = fetch(
      `http://127.0.0.1:${transport.address().port}/commands/executions`,
      { method: "POST", body: "{}" },
    )
      .then((response) => response.text())
      .then((body) => {
        assert.equal(body, "completed");
        settled = true;
      });
    // Observe the actual request before beginning maintenance.
    await received;
    let state = {
      id,
      generation: 1,
      phase: "normal",
      owner: null,
      drainOperations: [id],
    };
    const stopped = [];
    const control = createMaintenanceController(
      { installationId: id, poolId: id },
      {
        emergency: async () => 0,
        application: async (input) => {
          if (input.action === "maintenance") {
            state = {
              ...state,
              generation: state.generation + 1,
              phase: input.transition.phase,
            };
            return state;
          }
          return { state, unsettled: !settled };
        },
        publish: async (data) => data.state,
        docker: {
          stopServices: async (services) => {
            stopped.push(...services);
            if (services.includes("command-transport")) {
              assert.ok(
                settled,
                "transport stopped before admitted request settled",
              );
              transport.close();
              transport.closeAllConnections();
            }
            return services.map((service) => ({
              service,
              pid: 0,
              running: false,
            }));
          },
        },
        wait: async () => {
          assert.ok(transport.listening);
          assert.deepEqual(stopped, ["web"]);
          finish();
          await pending;
        },
      },
    );
    try {
      assert.equal(
        (await control({ phase: "draining", fixtureId: id })).stoppedWriters
          .length,
        5,
      );
      assert.equal(settled, true);
      assert.equal(transport.listening, false);
    } finally {
      finish();
      transport.close();
      transport.closeAllConnections();
      upstream.close();
      upstream.closeAllConnections();
      await pending;
    }
  },
);
