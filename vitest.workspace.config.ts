import { defineConfig } from "vitest/config";
import { IntegrationSequencer } from "./scripts/integration-shards.mjs";

export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    maxWorkers: process.env.TEST_DATABASE_URL ? 1 : 3,
    sequence: process.env.TEST_DATABASE_URL
      ? { sequencer: IntegrationSequencer }
      : {},
  },
});
