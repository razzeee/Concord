import { initReporting, reportException } from "@werkli/reporting/node";
import { createRunnerApp } from "./app.js";
import { createWorkbenchRuntime } from "./workbench-runtime.js";
import { commandSigningKeys } from "@werkli/commands/protocol";
import { executionDisabled } from "@werkli/commands/host-policy";
import { commandVerificationOutcomeSchema } from "@werkli/contracts";
import { join } from "node:path";
import { createCommandSources } from "./command-sources.js";
import {
  createHostCommandRuntime,
  unavailableCommandRuntime,
} from "./command-host-runtime.js";

await initReporting("runner");
const token = process.env.RUNNER_TOKEN;
if (!token) throw new Error("RUNNER_TOKEN is required");
const checkoutRoot = process.env.RUNNER_CHECKOUT_ROOT ?? "/tmp/werkli-runner";
const trustedHttpOrigins =
  process.env.RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS?.split(",").filter(
    Boolean,
  );
const sources = await createCommandSources(
  join(checkoutRoot, "command-sources"),
  { trustedHttpOrigins },
);
const hostRuntime = executionDisabled()
  ? undefined
  : await createHostCommandRuntime({
      root: checkoutRoot,
      consumePrivate: async (...args) => {
        const result = await verifyCommand("consume-private", ...args);
        return typeof result.bytes === "string"
          ? Buffer.from(result.bytes, "base64")
          : null;
      },
    }).catch((error) => {
      reportException(error);
      console.warn("command_runtime_configuration_unavailable");
      return { ...unavailableCommandRuntime, close: async () => {} };
    });
async function verifyCommand(
  action: "verify" | "claim-workbench" | "consume-private",
  decisionId: string,
  operationId: string,
  signedBodyDigest: string,
) {
  const response = await fetch(
    new URL(
      `/api/internal/command-policy-decisions/${decisionId}/${action}`,
      process.env.INTERNAL_API_URL!,
    ),
    {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ operationId, signedBodyDigest }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 403) {
    const denied = commandVerificationOutcomeSchema.parse(
      await response.json(),
    );
    if (!denied.verified) return denied;
    throw new Error("command_verification_invalid_response");
  }
  if (!response.ok) throw new Error("command_verification_unavailable");
  return response.json();
}

const workbench =
  hostRuntime &&
  createWorkbenchRuntime(checkoutRoot, () => hostRuntime.available());
const app = await createRunnerApp({
  token,
  checkoutRoot,
  allowLocalRepositories:
    process.env.RUNNER_ALLOW_LOCAL_REPOSITORIES === "true",
  commands: {
    trustedHttpOrigins,
    sources,
    runtime: hostRuntime,
    ...(workbench ? { workbench } : {}),
    signingKeys: commandSigningKeys(
      process.env.RUNNER_SIGNING_KEY
        ? {
            keyId: process.env.RUNNER_SIGNING_KEY_ID ?? "v1",
            key: process.env.RUNNER_SIGNING_KEY,
          }
        : undefined,
      process.env.RUNNER_SIGNING_KEYS_JSON,
    ),
    ...(process.env.RUNNER_VERIFICATION_TOKEN && process.env.INTERNAL_API_URL
      ? {
          verifyPreparation: async (decisionId, request, signal) => {
            const response = await fetch(
              new URL(
                `/api/internal/command-policy-decisions/${decisionId}/verify-preparation`,
                process.env.INTERNAL_API_URL!,
              ),
              {
                method: "POST",
                headers: {
                  authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify(request),
                signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
              },
            );
            if (response.status !== 403 && !response.ok)
              throw new Error("command_verification_unavailable");
            return commandVerificationOutcomeSchema.parse(
              await response.json(),
            );
          },
          verifyDecision: (decisionId, operationId, digest) =>
            verifyCommand("verify", decisionId, operationId, digest),
          claimWorkbench: (decisionId, operationId, digest) =>
            verifyCommand("claim-workbench", decisionId, operationId, digest),
        }
      : {}),
  },
});
app.addHook("onClose", async () => {
  await hostRuntime?.close();
  sources.close();
});

await app.listen({
  host: process.env.RUNNER_HOST ?? "127.0.0.1",
  port: Number(process.env.RUNNER_PORT ?? 4102),
});
