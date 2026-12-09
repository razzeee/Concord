import { fileURLToPath } from "node:url";
import {
  exceptionFilter,
  exceptionTransport,
  privacyOptions,
  type Correlation,
} from "./event.js";

let sdk: typeof import("@sentry/node") | undefined;
const root = fileURLToPath(new URL("../../../", import.meta.url));

export async function initReporting(service: "api" | "worker" | "runner") {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  const sentry = await import("@sentry/node");
  sdk = sentry;
  const filter = exceptionFilter(service, (filename) => {
    const path = filename.replace(/^file:\/\//, "");
    if (!path.startsWith(root)) return;
    const relative = path.slice(root.length);
    if (
      /^(apps|packages)\/[\w-]+\/(?:src|dist)\/(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]sx?$/.test(
        relative,
      )
    )
      return relative;
    return undefined;
  });
  sentry.initWithoutDefaultIntegrations({
    ...privacyOptions,
    dsn,
    release: process.env.SENTRY_RELEASE || undefined,
    integrations: [sentry.onUncaughtExceptionIntegration()],
    includeServerName: false,
    spotlight: false,
    tracesSampleRate: 0,
    enableRuntimeChannelInjection: false,
    transport: (options) =>
      exceptionTransport(sentry.makeNodeTransport(options), filter),
  });
}

export function reportException(error: unknown, tags: Correlation = {}) {
  sdk?.captureException(error, { tags });
}

export async function flushReporting() {
  await sdk?.flush(2000);
}
