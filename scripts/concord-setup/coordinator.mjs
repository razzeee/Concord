import { digest, validatePlan } from "./plan.mjs";
import { applyInvocation, bindInvocation } from "./elevation.mjs";
const refuse = (reason) => Object.assign(Error(reason), { exitCode: 3 });

export async function coordinate(options, dependencies) {
  const { preview, confirm, invoke } = dependencies;
  if (options.action === "apply") {
    const envelope = await dependencies.loadPlan(options.planPath);
    const plan = structuredClone(validatePlan(envelope.plan));
    const planHash = digest(plan);
    if (envelope.planHash !== planHash) throw refuse("plan_hash_mismatch");
    if (!plan.executable) throw refuse("plan_not_executable");
    if (
      digest(await dependencies.source(plan.source.root)) !==
      digest(plan.source)
    )
      throw refuse("source_changed");
    const invocation = (dependencies.prepareInvocation ?? applyInvocation)(
      plan,
      planHash,
    );
    await preview({ planHash, plan, invocation });
    if (!(await confirm(`apply concord-pilot ${planHash}`)))
      throw refuse("confirmation_declined");
    // Confirmation binds the bytes in memory, not a path that can be replaced.
    if (
      digest(await dependencies.source(plan.source.root)) !==
      digest(plan.source)
    )
      throw refuse("source_changed");
    if (digest(plan) !== planHash)
      throw refuse("plan_changed_after_confirmation");
    return invoke("apply", { plan_hash: planHash, plan }, invocation);
  }
  if (
    !["resume", "verify"].includes(options.action) ||
    (options.action === "verify" &&
      !["installed", "ready", "acceptance"].includes(options.level))
  )
    throw Error("setup_arguments_invalid");
  const status = await dependencies.status();
  if (!status || digest(status.plan) !== status.planHash)
    throw refuse("installed_plan_binding_invalid");
  const mutating =
    options.action === "resume" || options.level === "acceptance";
  const stop = status.state?.emergency;
  if (
    options.stopGeneration !== undefined &&
    (options.action !== "resume" ||
      !Number.isSafeInteger(options.stopGeneration) ||
      options.stopGeneration < 1 ||
      !stop?.active ||
      stop.generation !== options.stopGeneration)
  )
    throw refuse("emergency_generation_changed");
  if (mutating && stop?.active && options.stopGeneration === undefined)
    throw refuse("emergency_clear_confirmation_required");
  const payload = {
    plan_hash: status.planHash,
    ...(options.action === "verify" ? { level: options.level } : {}),
    ...(options.stopGeneration === undefined
      ? {}
      : { stop_generation: options.stopGeneration }),
  };
  const invocation = (dependencies.prepareRetainedInvocation ?? bindInvocation)(
    status.invocation,
    { operation: options.action, sequence: 0, ...payload },
  );
  if (mutating) {
    await preview({ ...status, invocation });
    if (
      !(await confirm(
        `apply concord-pilot ${status.planHash}${options.stopGeneration === undefined ? "" : ` clear-stop ${options.stopGeneration}`}`,
      ))
    )
      throw refuse("confirmation_declined");
  }
  return invoke(options.action, payload, invocation);
}
