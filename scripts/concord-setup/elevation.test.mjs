import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyInvocation,
  retainedInvocation,
  describeInvocation,
} from "./elevation.mjs";

test("apply elevates the helper from the approved checkout using the approved digest", () => {
  const plan = {
    source: { root: "/approved/checkout", helperDigest: "a".repeat(64) },
  };
  const invocation = applyInvocation(plan, "b".repeat(64));
  assert.equal(
    invocation.helper,
    "/approved/checkout/tools/concord-setup-host/target/release/concord-setup-host",
  );
  assert.equal(invocation.helperDigest, "a".repeat(64));
  plan.source.root = "/different/checkout";
  plan.source.helperDigest = "c".repeat(64);
  assert.equal(invocation.helperDigest, "a".repeat(64));
  const displayed = describeInvocation(invocation);
  assert.ok(displayed.includes(invocation.arguments[5]));
  assert.ok(displayed.includes(invocation.bootstrapDigest));
});

test("retained operations require the retained helper and never accept a checkout fallback", () => {
  assert.throws(() => retainedInvocation(null), /retained_helper/);
  const locator = {
    version: "concord-installer-location-v1",
    sourceHash: "a".repeat(64),
    helperDigest: "b".repeat(64),
    planHash: "c".repeat(64),
    helper: `/usr/local/libexec/concord-setup/${"a".repeat(64)}/concord-setup-host`,
  };
  assert.equal(retainedInvocation(locator).helper, locator.helper);
  assert.equal(retainedInvocation(locator).planHash, locator.planHash);
  assert.throws(
    () => retainedInvocation({ ...locator, helper: "/checkout/target/helper" }),
    /retained_helper/,
  );
  assert.throws(
    () => retainedInvocation(locator, "d".repeat(64)),
    /retained_plan/,
  );
});
