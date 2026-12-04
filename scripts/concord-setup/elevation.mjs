import { open, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { bootstrapCommand } from "./bootstrap.mjs";

const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const freeze = (value) =>
  Object.freeze({ ...value, arguments: Object.freeze([...value.arguments]) });

export function applyInvocation(plan, planHash) {
  if (
    !plan?.source?.root?.startsWith("/") ||
    !hash(plan.source.helperDigest) ||
    !hash(planHash)
  )
    throw Error("approved_helper_invalid");
  return freeze(
    bootstrapCommand(
      join(
        plan.source.root,
        "tools/concord-setup-host/target/release/concord-setup-host",
      ),
      plan.source.helperDigest,
      planHash,
      { operation: "apply", sequence: 0, plan_hash: planHash, plan },
    ),
  );
}

export function retainedInvocation(locator, planHash = locator?.planHash) {
  if (
    !locator ||
    locator.version !== "concord-installer-location-v1" ||
    !hash(locator.sourceHash) ||
    !hash(locator.helperDigest) ||
    !hash(locator.planHash) ||
    locator.helper !==
      `/usr/local/libexec/concord-setup/${locator.sourceHash}/concord-setup-host`
  )
    throw Error("retained_helper_invalid");
  if (planHash !== locator.planHash) throw Error("retained_plan_changed");
  return freeze(
    bootstrapCommand(locator.helper, locator.helperDigest, planHash, {
      operation: "status",
      sequence: 0,
      plan_hash: planHash,
    }),
  );
}

export function bindInvocation(invocation, request) {
  return freeze(
    bootstrapCommand(
      invocation.helper,
      invocation.helperDigest,
      invocation.planHash,
      request,
    ),
  );
}

export async function readRetainedLocator() {
  const path = "/usr/local/libexec/concord-setup/installation.json";
  try {
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      const stat = await lstat(parent);
      if (!stat.isDirectory() || stat.uid !== 0 || stat.mode & 0o022)
        throw Error("retained_helper_parent_untrusted");
      if (parent === "/") break;
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== 0 ||
        stat.nlink !== 1 ||
        stat.mode & 0o022 ||
        stat.size > 16384
      )
        throw Error("retained_helper_untrusted");
      const locator = JSON.parse(await file.readFile("utf8"));
      retainedInvocation(locator);
      return locator;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error.code === "ENOENT")
      throw Object.assign(Error("retained_helper_missing"), { exitCode: 3 });
    throw error;
  }
}

export function describeInvocation(invocation) {
  return `Privilege boundary\nHelper: ${invocation.helper}\nHelper SHA-256: ${invocation.helperDigest}\nPlan SHA-256: ${invocation.planHash}\nRequest SHA-256: ${invocation.requestDigest}\nBootstrap SHA-256: ${invocation.bootstrapDigest}\nExact reviewed bootstrap bytes follow:\n${invocation.arguments[5]}\nInvocation arguments: ${JSON.stringify(invocation.arguments.filter((_, index) => index !== 5))}\n`;
}
