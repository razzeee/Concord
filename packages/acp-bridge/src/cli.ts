#!/usr/bin/env node
import { createAcpBridge } from "./bridge.js";
import { parseBridgeConfig } from "./config.js";

const parsed = parseBridgeConfig(process.argv.slice(2), process.env);

if (parsed.kind === "help" || parsed.kind === "version") {
  process.stderr.write(parsed.message);
  process.exit(0);
}

if (parsed.kind === "error") {
  process.stderr.write(`[concord-acp] ${parsed.message}\n`);
  process.exit(1);
}

const bridge = createAcpBridge({
  config: parsed.config,
  input: process.stdin,
  output: process.stdout,
  stderr: process.stderr,
});

const shutdown = () => {
  void bridge.close().finally(() => {
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
