import { expect, test, vi } from "vitest";
import { exceptionFilter, exceptionTransport } from "./event.js";

test("keeps correlation and code locations without serializing exception or request data", () => {
  const filter = exceptionFilter("worker", (filename) =>
    filename === "worker.ts" ? filename : undefined,
  );
  const secret = "/api/webhooks/penpot/id/bearer-secret";
  const jobId = crypto.randomUUID();
  const frame = {
    filename: "worker.ts",
    lineno: 8,
    colno: 12,
    vars: { prompt: secret },
    context_line: secret,
    function: secret,
  };
  const result = filter({
    type: undefined,
    exception: {
      values: [
        {
          type: secret,
          value: secret,
          stacktrace: { frames: [frame, { filename: secret }] },
        },
      ],
    },
    request: { url: secret, data: secret, headers: { authorization: secret } },
    breadcrumbs: [{ message: secret }],
    message: secret,
    extra: { stdout: secret },
    contexts: { command: { stderr: secret } },
    user: { email: secret },
    server_name: secret,
    transaction: secret,
    tags: {
      jobId,
      operationId: secret,
      other: secret,
      queue: "penpot-webhook",
    },
  });
  expect(result?.tags).toEqual({
    service: "worker",
    queue: "penpot-webhook",
    jobId,
  });
  expect(result?.exception?.values?.[0]?.stacktrace?.frames).toEqual([
    { filename: "worker.ts", lineno: 8, colno: 12, in_app: true },
  ]);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(filter({ type: undefined, message: secret })).toBeNull();
});

test("drops an entire envelope if it carries an attachment", async () => {
  const send = vi.fn(async () => ({}));
  const transport = exceptionTransport(
    { send, flush: async () => true },
    exceptionFilter("api", () => undefined),
  );
  await transport.send([
    { event_id: "id", sent_at: "" },
    [
      [
        { type: "event" },
        { event_id: "id", exception: { values: [{ value: "private" }] } },
      ],
      [{ type: "attachment", length: 6, filename: "output" }, "secret"],
    ],
  ]);
  expect(send).not.toHaveBeenCalled();
});
