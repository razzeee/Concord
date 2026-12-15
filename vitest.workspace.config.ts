import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    maxWorkers: process.env.TEST_DATABASE_URL ? 1 : 3,
  },
});
