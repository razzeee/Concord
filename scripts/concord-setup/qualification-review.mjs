import { digest, buildSourceHash } from "./plan.mjs";
import { validateLaunch } from "./qualification-launch.mjs";
import {
  executionPhases,
  qualificationInputHash,
  validateQualificationEvidence,
  decodedResult,
} from "./qualification.mjs";
import { planGuest } from "./qualification-guest-plan.mjs";

const requireFact = (ok, reason) => {
  if (!ok) throw Error(reason);
};
export function reviewRecipe(launch, guest, wire) {
  if (
    Array.isArray(wire) &&
    wire.at(-1)?.blockers?.includes("qualification_boot_measurement_missing")
  )
    throw Error("qualification_boot_measurement_missing");
  validateLaunch(launch);
  requireFact(
    digest(
      planGuest(
        guest.plan.host,
        guest.plan.source,
        guest.candidate,
        guest.inputs,
      ),
    ) === digest(guest),
    "qualification_review_plan_changed",
  );
  requireFact(
    guest.candidate.sourceHash === launch.sourceHash &&
      digest(guest.inputs) === digest(launch.inputs),
    "qualification_review_inputs_changed",
  );
  const launchHash = digest(launch),
    phases = [...executionPhases, "unrelated-state"];
  requireFact(
    Array.isArray(wire) && wire.length === phases.length + 1,
    "qualification_trace_incomplete",
  );
  wire.forEach((row, i) =>
    requireFact(
      row.sequence === i &&
        row.launchHash === launchHash &&
        row.planHash === guest.planHash &&
        (i === phases.length
          ? row.type === "result" && row.status === "executed-awaiting-review"
          : row.type === "stage" && row.id === phases[i]),
      "qualification_trace_replayed",
    ),
  );
  const final = wire.at(-1),
    runs = [];
  if (
    !Array.isArray(final.bootMeasurements) ||
    final.bootMeasurements.length !== 2
  )
    throw Error("qualification_boot_measurement_missing");
  for (const phase of executionPhases) {
    const found = final.invocations.filter((r) => r.operation === phase);
    requireFact(found.length === 1, "qualification_invocation_missing");
    runs.push(found[0]);
  }
  const recipe = structuredClone(guest.candidate.recipe);
  recipe.provenance = {
    rpmdbHash: guest.candidate.rpmdbHash,
    repositories: guest.candidate.repositories,
  };
  const ids = new Set(runs.map((r) => r.id)),
    events = final.nativeEvents.filter((row) => ids.has(row.invocationId));
  const measurements = {};
  for (const [step, b] of Object.entries(recipe.writeBudgets)) {
    const intervals = events
      .filter((x) => x.event.kind === "measurement" && x.event.step === step)
      .map((x) => x.event.measurement);
    requireFact(intervals.length > 0, "qualification_write_unmeasured");
    const peakBytes =
      step === "application-data"
        ? Math.max(...intervals.map((x) => x.baselineAvailable)) -
          Math.min(...intervals.map((x) => x.minimumAvailable))
        : Math.max(...intervals.map((x) => x.peakBytes));
    measurements[step] = {
      scope: step,
      role: b.role,
      filesystem: intervals[0].filesystem,
      peakBytes,
      marginBytes: guest.inputs.marginBytes,
      intervals,
    };
  }
  const host = Object.fromEntries(
    ["machineId", "bootId", "kernel", "cpus", "memoryBytes"].map((k) => [
      k,
      guest.plan.host[k],
    ]),
  );
  recipe.evidence = {
    version: "concord-qualification-evidence-v4",
    sourceHash: launch.sourceHash,
    inputHash: qualificationInputHash(recipe),
    profile: "fedora-44-x64-preinstalled",
    runId: launchHash,
    planHash: guest.planHash,
    hostHash: digest(host),
    manifestHash: digest(guest.plan.source.manifest),
    host,
    runs,
    events,
    measurements,
    sentinel: final.sentinel,
    bootMeasurements: final.bootMeasurements,
  };
  validateQualificationEvidence(recipe);
  for (const [i, run] of runs.entries())
    if (run.operation !== "interrupt")
      requireFact(
        digest(decodedResult(run)) === digest(wire[i].result),
        "qualification_wire_output_mismatch",
      );
  requireFact(
    Buffer.byteLength(JSON.stringify(recipe)) <= 524288,
    "qualification_recipe_unbounded",
  );
  return {
    version: "concord-qualification-review-v2",
    reportHash: digest({ launch, guest, wire }),
    sourceHash: buildSourceHash(guest.plan.source.manifest),
    recipe,
  };
}
