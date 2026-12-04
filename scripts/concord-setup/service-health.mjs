import { loadServiceSecrets } from "./service-config.mjs";
try {
  const role = process.argv[2];
  await loadServiceSecrets(role);
  const paths = {
    api: "http://127.0.0.1:4100/health/ready",
    worker: "http://127.0.0.1:4101/health/ready",
    runner: "http://127.0.0.1:4102/health",
    "command-transport": "http://127.0.0.1:4103/_health",
  };
  if (!paths[role]) throw Error();
  const response = await fetch(paths[role], {
    headers:
      role === "runner"
        ? { authorization: `Bearer ${process.env.RUNNER_TOKEN}` }
        : {},
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw Error();
} catch {
  process.exitCode = 1;
}
