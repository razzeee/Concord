import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { createDatabase } from "@concord/database";
import {
  commandVerificationRequestSchema,
  commandPreparationVerificationSchema,
  idSchema,
} from "@concord/contracts";
import {
  verifyExecutionAuthority,
  consumePrivateResponse,
  verifyCommandPreparationAuthority,
} from "@concord/commands/execution";

export function registerCommandVerification(
  app: FastifyInstance,
  db: ReturnType<typeof createDatabase>["db"],
  encryptionKey: string,
  token?: string,
) {
  for (const action of [
    "verify",
    "verify-preparation",
    "claim-workbench",
    "consume-private",
  ] as const)
    app.post(
      `/api/internal/command-policy-decisions/:decisionId/${action}`,
      async (request, reply) => {
        const supplied = Buffer.from(
          request.headers.authorization?.replace(/^Bearer /, "") ?? "",
        );
        const expected = Buffer.from(token ?? "");
        const deny = () => reply.code(403).send({ verified: false });
        if (
          expected.length < 32 ||
          request.headers.origin ||
          request.headers.cookie ||
          !request.headers.authorization?.startsWith("Bearer ") ||
          expected.length !== supplied.length ||
          !timingSafeEqual(expected, supplied)
        )
          return deny();
        const decision = idSchema.safeParse(
          (request.params as { decisionId: string }).decisionId,
        );
        if (!decision.success) return deny();
        if (action === "verify-preparation") {
          const body = commandPreparationVerificationSchema.safeParse(
            request.body,
          );
          if (!body.success) return deny();
          return (
            (await verifyCommandPreparationAuthority(
              db,
              decision.data,
              body.data,
            )) ?? deny()
          );
        }
        const body = commandVerificationRequestSchema.safeParse(request.body);
        if (!body.success) return deny();
        if (action === "consume-private") {
          reply.header("Cache-Control", "no-store");
          const value = await consumePrivateResponse(
            db,
            decision.data,
            body.data.operationId,
            body.data.signedBodyDigest,
            encryptionKey,
          );
          if (!value) return deny();
          try {
            return { bytes: value.toString("base64") };
          } finally {
            value.fill(0);
          }
        }
        const result = await verifyExecutionAuthority(
          db,
          decision.data,
          body.data.operationId,
          body.data.signedBodyDigest,
          action === "claim-workbench",
        );
        return result ?? deny();
      },
    );
}
