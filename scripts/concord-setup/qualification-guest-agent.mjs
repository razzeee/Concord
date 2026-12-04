import { discoverHost } from "./discover.mjs";
import { resolveCandidate } from "./qualification-resolver.mjs";
import { deriveInstallation, digest } from "./plan.mjs";
import { planGuest } from "./qualification-guest-plan.mjs";
import { release, totalmem } from "node:os";
import { operatorWorkOnGuest } from "./qualification-work.mjs";

// Invoked after the fixed guest bootstrap has irreversibly dropped identity.
// This process has neither the virtio authorization channel nor root authority.
if (process.getuid() === 0) throw Error("qualification_operator_required");
const chunks = [];
let size = 0;
for await (const b of process.stdin) {
  size += b.length;
  if (size > 4 * 1024 ** 2) throw Error("qualification_agent_input_unbounded");
  chunks.push(b);
}
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
try {
  if (process.argv[2] === "operator-work") {
    process.stdout.write(
      JSON.stringify(
        await operatorWorkOnGuest(input.runId, input.previous ?? null),
      ),
    );
  } else if (process.argv[2] === "prepare") {
    const facts = {
      ...(await discoverHost()),
      kernel: release(),
      memoryBytes: totalmem(),
    };
    const candidate = await resolveCandidate(input.source, facts, input.inputs);
    const plan = deriveInstallation(facts, candidate.recipe, input.source);
    process.stdout.write(
      JSON.stringify({ facts, candidate, plan, planHash: digest(plan) }),
    );
  } else if (process.argv[2] === "finalize") {
    const { prepared, inspection, source, inputs } = input;
    if (
      inspection.plan_hash !== prepared.planHash ||
      inspection.helperDigest !== source.helperDigest ||
      inspection.sourceHash !== digest(source.manifest) ||
      inspection.machine_id !== prepared.facts.machineId ||
      inspection.boot_id !== prepared.facts.bootId
    )
      throw Error("qualification_inspection_binding");
    const facts = {
      ...prepared.facts,
      filesystems: inspection.filesystems,
      packages: inspection.packages,
      privilegedInspection: inspection,
      blockers: prepared.facts.blockers.filter(
        (b) => !["packages_unverified", "storage_unverified"].includes(b),
      ),
    };
    const candidate = {
      ...prepared.candidate,
      recipe: {
        ...prepared.candidate.recipe,
        selinuxPolicyDigest: inspection.selinuxPolicyDigest,
      },
    };
    process.stdout.write(
      JSON.stringify(planGuest(facts, source, candidate, inputs)),
    );
  } else throw Error("qualification_agent_mode_invalid");
} catch (error) {
  process.stderr.write(
    `${/^[a-z_:,]+$/.test(error.message) ? error.message : "qualification_agent_failed"}\n`,
  );
  process.exitCode = 3;
}
