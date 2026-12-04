import { loadServiceSecrets, assertServiceStartup } from "./service-config.mjs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export async function startService(role, dependencies = {}) {
  await (dependencies.loadSecrets ?? loadServiceSecrets)(role);
  await (dependencies.assertStartup ?? assertServiceStartup)(role);
  if (role === "command-transport") {
    const { acquireMaintenanceOwnership, pilotMaintenanceOptions } =
      await import("../../packages/commands/dist/runtime-maintenance.js");
    const ownership = await (
      dependencies.acquireOwnership ??
      (() =>
        acquireMaintenanceOwnership(
          pilotMaintenanceOptions(process.env.CONCORD_POOL_ID),
          "normal",
        ))
    )();
    try {
      const { startRunnerTransport } =
        await import("../../tests/fixtures/command-runner-proxy.mjs");
      const server = await startRunnerTransport(
        dependencies.environment ?? process.env,
        dependencies.port ?? 4103,
      );
      server.once("close", () => {
        void ownership.close();
      });
      return server;
    } catch (error) {
      await ownership.close();
      throw error;
    }
  }
  const modules = {
    api: "../../apps/api/dist/server.js",
    worker: "../../apps/worker/dist/worker.js",
    runner: "../../apps/runner/dist/server.js",
  };
  if (!modules[role]) throw Error("pilot_service_role_invalid");
  return import(new URL(modules[role], import.meta.url));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await startService(process.argv[2]);
  } catch {
    console.error("pilot_service_start_refused");
    process.exitCode = 3;
  }
}
