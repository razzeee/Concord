import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testMatch: [
    "command-runtime.acceptance.ts",
    "workbench-command-approval.spec.ts",
  ],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 900000,
  forbidOnly: true,
  outputDir:
    process.env.WERKLI_BROWSER_ARTIFACTS ?? "/tmp/concord-browser-artifacts",
  use: { ...base.use, trace: "off", screenshot: "off", video: "off" },
  reporter: [
    ["json", { outputFile: process.env.WERKLI_BROWSER_REPORT ?? undefined }],
  ],
});
