import { timingSafeEqual } from "node:crypto";
import Fastify from "fastify";

const token = process.env.RUNNER_TOKEN;
if (!token || token.length < 24) throw new Error("RUNNER_TOKEN of at least 24 characters is required");
const app = Fastify({ logger: true });

app.addHook("onRequest", async (request, reply) => {
  const authorization = request.headers.authorization;
  const supplied = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  const valid = supplied.length === token.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(token));
  if (!valid) return reply.code(401).send({ error: { code: "unauthorized", message: "Runner authentication failed", requestId: request.id } });
});

app.get("/health", async () => ({ status: "ok", service: "runner" }));
app.get("/capabilities", async () => ({ execution: false, isolation: "rootless-docker", reason: "Command execution begins in milestone 4" }));

await app.listen({ host: process.env.RUNNER_HOST ?? "127.0.0.1", port: Number(process.env.RUNNER_PORT ?? 4102) });
