import { createRunnerApp } from "./app.js";

const token = process.env.RUNNER_TOKEN;
if (!token) throw new Error("RUNNER_TOKEN is required");
const app = await createRunnerApp({
  token,
  checkoutRoot: process.env.RUNNER_CHECKOUT_ROOT ?? "/tmp/concord-runner",
  allowLocalRepositories: process.env.RUNNER_ALLOW_LOCAL_REPOSITORIES === "true",
});

await app.listen({ host: process.env.RUNNER_HOST ?? "127.0.0.1", port: Number(process.env.RUNNER_PORT ?? 4102) });
