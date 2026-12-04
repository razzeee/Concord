import { loadServiceSecrets } from "./service-config.mjs";
try {
  await loadServiceSecrets("runner");
  const response = await fetch("http://127.0.0.1:4102/capabilities", {
    headers: { authorization: `Bearer ${process.env.RUNNER_TOKEN}` },
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw Error();
  const value = await response.json();
  if (value.execution !== true || value.reason !== "ready") throw Error();
  process.stdout.write(
    JSON.stringify({ execution: true, reason: "ready" }) + "\n",
  );
} catch {
  process.exitCode = 1;
}
