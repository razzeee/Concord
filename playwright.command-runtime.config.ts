import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({ ...base, testMatch: "command-runtime.acceptance.ts", retries: 0, timeout: 900000 });
