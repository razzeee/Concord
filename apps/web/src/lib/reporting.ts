/// <reference types="vite/client" />
import {
  captureException,
  globalHandlersIntegration,
  init,
  makeFetchTransport,
} from "@sentry/browser";
import {
  exceptionFilter,
  exceptionTransport,
  privacyOptions,
} from "@concord/reporting/event";
import { ApiError } from "./api-client";

const dsn = import.meta.env.VITE_SENTRY_DSN;

if (dsn) {
  const filter = exceptionFilter("web", (filename) => {
    const url = URL.parse(filename);
    if (url?.origin !== location.origin) return;
    if (/^\/assets\/[\w.-]+-[\w-]{8}\.js$/.test(url.pathname))
      return `app://${url.pathname}`;
    if (
      import.meta.env.DEV &&
      /^\/src\/(?:[\w-]+\/)*[\w.-]+\.tsx?$/.test(url.pathname)
    )
      return url.pathname;
    return undefined;
  });
  init({
    ...privacyOptions,
    dsn,
    release: import.meta.env.VITE_SENTRY_RELEASE || undefined,
    defaultIntegrations: false,
    integrations: [globalHandlersIntegration()],
    transport: (options) =>
      exceptionTransport(makeFetchTransport(options), filter),
    transportOptions: {
      fetchOptions: { credentials: "omit", referrerPolicy: "no-referrer" },
    },
    beforeSend(event, hint) {
      if (hint.originalException instanceof ApiError) {
        if (hint.originalException.status < 500) return null;
        event.tags = { requestId: hint.originalException.requestId };
      }
      return event;
    },
  });
}

export const reactErrorOptions = dsn
  ? {
      onCaughtError(error: unknown) {
        console.error(error);
        captureException(error);
      },
    }
  : undefined;
