import { readRunnerCapabilities } from "../packages/commands/dist/protocol.js";

const { RUNNER_URL = "http://127.0.0.1:4102", RUNNER_TOKEN } = process.env;
const capabilities = RUNNER_TOKEN
  ? await readRunnerCapabilities(RUNNER_URL, RUNNER_TOKEN, 3000).catch(
      () => null,
    )
  : null;

if (capabilities?.runnerKind === "instance") {
  console.log(`Instance runner: ${capabilities.reason}`);
} else {
  console.error(
    "Could not verify the configured runner. Check RUNNER_URL and RUNNER_TOKEN.",
  );
  process.exitCode = 1;
}
