import { deriveInstallation, digest, buildSourceHash } from "./plan.mjs";
import {
  validateInputs,
  exactKeys,
  rpmdbHash,
} from "./qualification-resolver.mjs";

export function planGuest(facts, source, candidate, inputs) {
  validateInputs(inputs);
  exactKeys(candidate, [
    "version",
    "sourceHash",
    "inputsHash",
    "rpmdbHash",
    "repositories",
    "observations",
    "recipe",
    "executable",
  ]);
  if (
    candidate.version !== "concord-qualified-input-candidate-v1" ||
    candidate.executable !== false ||
    candidate.sourceHash !== buildSourceHash(source.manifest) ||
    candidate.inputsHash !== digest(inputs) ||
    candidate.rpmdbHash !== rpmdbHash(facts.packages) ||
    candidate.recipe.evidence !== null ||
    facts.release !== "44" ||
    facts.architecture !== "x64" ||
    source.dirty
  )
    throw Error("qualification_candidate_binding_invalid");
  if (
    candidate.recipe.sourceHash !== candidate.sourceHash ||
    digest(candidate.recipe.images) !== digest(inputs.images) ||
    digest(candidate.recipe.writeBudgets) !== digest(inputs.writeBudgets)
  )
    throw Error("qualification_candidate_inputs_changed");
  if (
    digest(candidate.recipe.provenance) !==
    digest({
      rpmdbHash: candidate.rpmdbHash,
      repositories: candidate.repositories,
    })
  )
    throw Error("qualification_candidate_provenance_changed");
  const plan = deriveInstallation(facts, candidate.recipe, source);
  if (plan.packages.length)
    throw Error("package_installation_decision_required");
  if (!plan.executable)
    throw Error(`qualification_guest_prerequisites:${plan.blockers.join(",")}`);
  return {
    version: "concord-qualification-guest-plan-v1",
    candidate,
    inputs,
    plan,
    planHash: digest(plan),
  };
}
