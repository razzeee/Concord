import { setTimeout as delay } from "node:timers/promises";
import { digest } from "./plan.mjs";
import { assertEmergencyOpen } from "./emergency-gate.mjs";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const equal = (left, right) =>
  left !== undefined && right !== undefined && digest(left) === digest(right);

export function createMaintenanceController(
  context,
  { application, docker, publish, recordServices, wait = delay, emergency },
) {
  const installationId = context.installationId;
  const poolId = context.poolId ?? context.identities?.poolId;
  const check =
    emergency ??
    ((generation) =>
      assertEmergencyOpen(
        `${context.deploymentDir ?? "/etc/concord/deployments/concord-pilot"}/maintenance/emergency`,
        installationId,
        generation,
      ));
  if (!UUID.test(installationId) || !UUID.test(poolId))
    throw Error("maintenance_identity_invalid");
  const observe = async () => {
    const result = await application({
      action: "maintenance-state",
      installation: { id: installationId },
    });
    if (
      result?.state?.id !== installationId ||
      !Number.isSafeInteger(result.state.generation) ||
      result.state.generation < 1 ||
      typeof result.unsettled !== "boolean"
    )
      throw Error("maintenance_database_unverified");
    return result;
  };
  const transition = async (current, phase, owner) => {
    if (current.phase === phase) {
      if (!equal(current.owner, owner))
        throw Error("maintenance_owner_changed");
      return current;
    }
    const next = await application({
      action: "maintenance",
      transition: {
        id: installationId,
        generation: current.generation,
        phase,
        owner,
      },
    });
    if (
      next.id !== installationId ||
      next.generation !== current.generation + 1 ||
      next.phase !== phase ||
      !equal(next.owner, owner)
    )
      throw Error("maintenance_transition_unverified");
    return next;
  };
  const project = async (state, data) => {
    const projection = {
      version: "concord-maintenance-v1",
      installationId,
      poolId,
      generation: state.generation,
      phase: state.phase,
      owner: state.owner,
      operations:
        state.phase === "physical" ? data.operations : state.drainOperations,
    };
    const result = await publish({
      state: projection,
      fixtureId: data.fixtureId,
      ...(data.host ? { host: data.host } : {}),
      ...(data.cleanup ? { cleanup: data.cleanup } : {}),
    });
    if (!equal(result.state ?? result, projection))
      throw Error("maintenance_publication_unverified");
    return projection;
  };
  const control = async (data) => {
    const generation = [
      "normal",
      "restoring",
      "initialize",
      "physical",
    ].includes(data.phase)
      ? await check()
      : undefined;
    if (!UUID.test(data.fixtureId ?? ""))
      throw Error("maintenance_fixture_invalid");
    const drained =
      data.owner === null &&
      data.drain?.phase === "draining" &&
      Array.isArray(data.drain.stoppedWriters) &&
      data.drain.stoppedWriters.length === 5 &&
      data.drain.stoppedWriters.every(
        (writer) => writer.pid === 0 && writer.running === false,
      );
    if (
      data.phase === "restoring" &&
      !drained &&
      (!data.cleanup ||
        data.cleanup.fixtureId !== data.fixtureId ||
        data.cleanup.state !== "verified" ||
        data.cleanup.sourceCleanup !== "completed" ||
        data.cleanup.workspaceCleanup !== "completed")
    )
      throw Error("maintenance_cleanup_unverified");
    let { state } = await observe();
    if (data.phase === "status")
      return {
        phase: state.phase,
        owner: state.owner,
        generation: state.generation,
      };
    if (data.phase === "reclaiming") {
      if (state.phase !== "restoring")
        await control({ phase: "draining", fixtureId: data.fixtureId });
      const cleanup = await application({
        action: "fixture-cleanup",
        installation: { id: installationId },
        fixtureId: data.fixtureId,
        workspaces: data.workspaces,
      });
      if (cleanup?.state !== "verified" || cleanup.fixtureId !== data.fixtureId)
        throw Error("maintenance_cleanup_unverified");
      await docker.restoreTransport();
      await recordServices?.();
      await control({
        phase: "restoring",
        fixtureId: data.fixtureId,
        owner: null,
        cleanup,
      });
      await control({ phase: "normal", fixtureId: data.fixtureId });
      return { verified: true, cleanup, quarantine: [] };
    }
    if (data.phase === "draining") {
      if (
        !["normal", "draining", "restoring"].includes(state.phase) ||
        (state.phase === "restoring" && state.owner)
      )
        throw Error("maintenance_phase_conflict");
      const ingress = await docker.stopServices(["web"]);
      state = await transition(state, "draining", null);
      await project(state, data);
      const deadline = Date.now() + 900000;
      for (;;) {
        const current = await observe();
        if (
          current.state.phase !== "draining" ||
          current.state.generation !== state.generation
        )
          throw Error("maintenance_generation_changed");
        if (!current.unsettled) break;
        if (Date.now() >= deadline) throw Error("maintenance_drain_pending");
        await wait(250);
      }
      const writers = await docker.stopServices([
        "api",
        "worker",
        "runner",
        "command-transport",
      ]);
      return {
        phase: "draining",
        owner: null,
        stoppedWriters: [...ingress, ...writers],
      };
    }
    if (data.phase === "physical") {
      if (
        !data.owner ||
        !data.host ||
        !Array.isArray(data.operations) ||
        !data.operations.length ||
        data.operations.some((id) => !UUID.test(id))
      )
        throw Error("maintenance_owner_invalid");
      state = await transition(state, "physical", data.owner);
      await project(state, data);
      return { phase: "physical", owner: state.owner };
    }
    if (data.phase === "restoring") {
      state = await transition(state, "restoring", data.owner);
      await project(state, data);
      return { phase: "restoring", owner: state.owner, verified: true };
    }
    if (data.phase === "initialize") {
      if (!["initializing", "restoring"].includes(state.phase))
        throw Error("maintenance_phase_conflict");
      state = await transition(state, "restoring", null);
      await project(state, data);
      return { phase: "restoring", owner: null, verified: true };
    }
    if (data.phase === "normal") {
      if (!["restoring", "normal"].includes(state.phase))
        throw Error("maintenance_phase_conflict");
      if (state.phase === "normal") await project(state, data);
      await docker.startServices(["runner"]);
      const runner = await docker.verifyRunner();
      if (!runner.ready) throw Error("maintenance_runner_not_ready");
      if (state.phase === "restoring") {
        state = await transition(state, "normal", null);
      }
      await project(state, data);
      await docker.startTransport?.();
      await docker.startServices(["api", "worker", "web"]);
      const ready = await (docker.waitReady ?? docker.verifyReady).call(
        docker,
        { installationId },
      );
      if (!ready.ready) throw Error("maintenance_restoration_incomplete");
      await recordServices?.();
      await check(generation);
      return { phase: "normal", owner: null, verified: true };
    }
    if (data.phase === "blocked") {
      state = await transition(state, "blocked", state.owner);
      await project(state, data);
      return { phase: "blocked", owner: state.owner };
    }
    throw Error("maintenance_phase_invalid");
  };
  return control;
}
