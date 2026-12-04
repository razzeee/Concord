import { digest } from "./plan.mjs";

// The engine creates a stopped actor. Its identity is durable before start.
// Recovery may find that create/start succeeded despite a lost response, but
// it cannot create a replacement once an identity has been recorded.
export async function launchOwnedActor(intent, previous, engine, record) {
  const intentDigest = digest(intent);
  await engine.check?.();
  if (
    previous &&
    (previous.version !== "concord-owned-launch-v1" ||
      previous.intentDigest !== intentDigest)
  )
    throw Error("launch_intent_changed");
  let state = previous ?? {
    version: "concord-owned-launch-v1",
    intentDigest,
    intent,
    phase: "intent",
  };
  const save = async (value) => {
    await record(value);
    state = value;
  };
  if (!previous) {
    if (await engine.find(intent.name))
      throw Error("launch_name_already_owned");
    await save(state);
  }
  let actor;
  if (state.phase === "intent") {
    actor = await engine.find(intent.name);
    if (!actor) actor = await engine.create();
    await engine.verify(actor);
    if (actor.phase !== "created")
      throw Error("launch_unrecorded_actor_started");
    await save({ ...state, phase: "created", identity: actor.identity });
  } else {
    actor = await engine.inspect(state.identity.id);
    await engine.verify(actor);
    if (digest(actor.identity) !== digest(state.identity))
      throw Error("launch_actor_replaced");
  }
  if (actor.phase === "created") {
    if (state.phase !== "created") throw Error("launch_actor_restarted");
    const generation = await engine.check?.();
    try {
      await engine.start(actor.identity.id);
    } catch (error) {
      try {
        await engine.check?.(generation);
      } catch {
        await engine.stop(actor.identity.id);
      }
      throw error;
    }
    try {
      await engine.check?.(generation);
    } catch (error) {
      await engine.stop(actor.identity.id);
      throw error;
    }
    actor = await engine.inspect(actor.identity.id);
    await engine.verify(actor);
    if (digest(actor.identity) !== digest(state.identity))
      throw Error("launch_actor_replaced");
  }
  if (!["running", "exited"].includes(actor.phase))
    throw Error("launch_actor_state_invalid");
  if (state.startedAt && actor.startedAt !== state.startedAt)
    throw Error("launch_actor_restarted");
  await save({ ...state, phase: actor.phase, startedAt: actor.startedAt });
  return {
    actor,
    state,
    save: async (update) => {
      await save({ ...state, ...update });
      return state;
    },
  };
}
