import { createRunnerApp } from "./app.js";
import { commandSigningKeys } from "@concord/commands/protocol";
import { commandVerificationOutcomeSchema } from "@concord/contracts";

const token = process.env.RUNNER_TOKEN;
if (!token) throw new Error("RUNNER_TOKEN is required");
const app = await createRunnerApp({
  token,
  checkoutRoot: process.env.RUNNER_CHECKOUT_ROOT ?? "/tmp/concord-runner",
  allowLocalRepositories: process.env.RUNNER_ALLOW_LOCAL_REPOSITORIES === "true",
  commands: {
    trustedHttpOrigins: process.env.RUNNER_TRUSTED_REPOSITORY_HTTP_ORIGINS?.split(",").filter(Boolean),
    signingKeys: commandSigningKeys(process.env.RUNNER_SIGNING_KEY ? { keyId: process.env.RUNNER_SIGNING_KEY_ID ?? "v1", key: process.env.RUNNER_SIGNING_KEY } : undefined, process.env.RUNNER_SIGNING_KEYS_JSON),
    ...(process.env.RUNNER_VERIFICATION_TOKEN && process.env.INTERNAL_API_URL ? {
      verifyPreparation: async (decisionId, request, signal) => {
        const response = await fetch(new URL(`/api/internal/command-policy-decisions/${decisionId}/verify-preparation`, process.env.INTERNAL_API_URL!), { method: "POST", headers: { authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
        if (response.status !== 403 && !response.ok) throw new Error("command_verification_unavailable");
        return commandVerificationOutcomeSchema.parse(await response.json());
      },
      verifyDecision: async (decisionId: string, operationId: string, signedBodyDigest: string) => {
        const response = await fetch(new URL(`/api/internal/command-policy-decisions/${decisionId}/verify`, process.env.INTERNAL_API_URL!), { method: "POST", headers: { authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ operationId, signedBodyDigest }), signal: AbortSignal.timeout(10_000) });
        if (response.status === 403) {
          const denied = commandVerificationOutcomeSchema.parse(await response.json());
          if (!denied.verified) return denied;
          throw new Error("command_verification_invalid_response");
        }
        if (!response.ok) throw new Error("command_verification_unavailable");
        return response.json();
      },
    } : {}),
  },
});

await app.listen({ host: process.env.RUNNER_HOST ?? "127.0.0.1", port: Number(process.env.RUNNER_PORT ?? 4102) });
