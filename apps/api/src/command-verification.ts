import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { createDatabase } from "@concord/database";
import { commandVerificationRequestSchema, idSchema } from "@concord/contracts";
import { verifyExecutionAuthority } from "@concord/commands/execution";

export function registerCommandVerification(app: FastifyInstance, db: ReturnType<typeof createDatabase>["db"], token?: string) {
  app.post("/api/internal/command-policy-decisions/:decisionId/verify", async (request, reply) => {
    const supplied = Buffer.from(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
    const expected = Buffer.from(token ?? "");
    const deny = () => reply.code(403).send({ verified: false });
    if (expected.length < 32 || request.headers.origin || request.headers.cookie || !request.headers.authorization?.startsWith("Bearer ") || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return deny();
    const body = commandVerificationRequestSchema.safeParse(request.body);
    const decision = idSchema.safeParse((request.params as { decisionId: string }).decisionId);
    if (!body.success || !decision.success) return deny();
    const result = await verifyExecutionAuthority(db, decision.data, body.data.operationId, body.data.signedBodyDigest);
    return result ?? deny();
  });
}
