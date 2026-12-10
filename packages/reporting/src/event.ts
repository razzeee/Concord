import type {
  EnvelopeItem,
  Event,
  EventItem,
  StackFrame,
  Transport,
} from "@sentry/core";

type Service = "api" | "worker" | "runner" | "web";
export type Correlation = {
  requestId?: string;
  jobId?: string;
  operationId?: string;
  queue?: string;
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const errorTypes = new Set([
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "AggregateError",
]);

export const privacyOptions = {
  sendClientReports: false,
  maxBreadcrumbs: 0,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    stackFrameVariables: false,
    frameContextLines: 0,
    databaseQueryData: false,
    queues: false,
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    graphQL: { document: false, variables: false },
  },
};

function isExceptionItem(item: EnvelopeItem): item is EventItem {
  return item[0].type === "event";
}

// Filter at the transport: SDK-internal errors bypass beforeSend, and
// attachments and sessions can travel outside the event itself.
export function exceptionTransport(
  transport: Transport,
  filter: (event: Event) => Event | null,
): Transport {
  return {
    flush: (timeout) => transport.flush(timeout),
    send([header, items]) {
      const item = items[0];
      if (items.length !== 1 || !item || !isExceptionItem(item))
        return Promise.resolve({});
      const event = filter(item[1]);
      if (!event?.event_id) return Promise.resolve({});
      event.sdk = {
        ...(header.sdk?.name !== undefined ? { name: header.sdk.name } : {}),
        ...(header.sdk?.version !== undefined
          ? { version: header.sdk.version }
          : {}),
        settings: { infer_ip: "never" },
      };
      return transport.send([
        {
          event_id: event.event_id,
          sent_at: new Date().toISOString(),
          ...(header.sdk !== undefined ? { sdk: header.sdk } : {}),
        },
        [[{ type: "event" }, event]],
      ]);
    },
  };
}

export function exceptionFilter(
  service: Service,
  codeLocation: (filename: string) => string | undefined,
) {
  return (event: Event): Event | null => {
    const exception = event.exception?.values?.at(-1);
    if (!exception) return null;
    const frames: StackFrame[] = [];
    for (const frame of exception.stacktrace?.frames ?? []) {
      const filename = frame.filename && codeLocation(frame.filename);
      if (filename)
        frames.push({
          filename,
          ...(frame.lineno !== undefined ? { lineno: frame.lineno } : {}),
          ...(frame.colno !== undefined ? { colno: frame.colno } : {}),
          in_app: true,
        });
    }
    const tags: Record<string, string> = { service };
    for (const key of ["requestId", "jobId", "operationId"]) {
      const id = event.tags?.[key];
      if (typeof id === "string" && uuid.test(id)) tags[key] = id;
    }
    const queue = event.tags?.queue;
    if (
      service === "worker" &&
      typeof queue === "string" &&
      /^[a-z]+(?:-[a-z]+){1,4}$/.test(queue)
    )
      tags.queue = queue;
    return {
      type: undefined,
      ...(event.event_id !== undefined ? { event_id: event.event_id } : {}),
      ...(event.timestamp !== undefined ? { timestamp: event.timestamp } : {}),
      ...(event.platform !== undefined ? { platform: event.platform } : {}),
      ...(event.release !== undefined ? { release: event.release } : {}),
      ...(event.environment !== undefined
        ? { environment: event.environment }
        : {}),
      ...(event.level !== undefined ? { level: event.level } : {}),
      tags,
      exception: {
        values: [
          {
            type:
              exception.type && errorTypes.has(exception.type)
                ? exception.type
                : "Error",
            value: `Concord ${service} exception`,
            stacktrace: { frames },
          },
        ],
      },
    };
  };
}
