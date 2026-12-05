import { createServer, request } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Acceptance-only transport coordination. No adapter, signature, request body or
// runner response is replaced. Preparation credentials are streamed, not logged.
export function createRunnerTransport({ target, token }) {
  const destination = new URL(target);
  if (
    destination.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "runner"].includes(destination.hostname) ||
    !token
  )
    throw Error("private test transport required");
  let armed = null,
    held = null,
    released = null;
  const cancellations = [];
  const server = createServer(async (req, res) => {
    const fail = (status) => {
      res.writeHead(status);
      res.end();
    };
    const json = (value) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(value));
    };
    if (req.url === "/_health") return json({ ready: true });
    if (req.method === "POST" && req.url === "/workbench/v1/chat/completions") {
      const body = [];
      let size = 0;
      for await (const bytes of req) {
        size += bytes.length;
        if (size > 1048576) return fail(413);
        body.push(bytes);
      }
      let messages;
      try {
        messages = JSON.parse(Buffer.concat(body).toString()).messages;
      } catch {
        return fail(400);
      }
      if (!Array.isArray(messages)) return fail(400);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish_reason) =>
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-approval",
            object: "chat.completion.chunk",
            model: "gpt-4o-mini",
            choices: [{ index: 0, delta, finish_reason }],
          })}\n\n`,
        );
      if (messages.some((message) => message?.role === "tool")) {
        chunk(
          { role: "assistant", content: "Command review completed." },
          "stop",
        );
      } else {
        chunk(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_approval",
                type: "function",
                function: {
                  name: "request_command",
                  arguments: JSON.stringify({
                    executable: "node",
                    arguments: ["--version"],
                    workingDirectory: ".",
                  }),
                },
              },
            ],
          },
          null,
        );
        chunk({}, "tool_calls");
      }
      return res.end("data: [DONE]\n\n");
    }
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) return fail(400);
    if (req.url?.startsWith("/_control/")) {
      const supplied = String(req.headers["x-acceptance-token"] ?? "");
      if (
        Buffer.byteLength(supplied) !== Buffer.byteLength(token) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
      )
        return fail(403);
      if (req.method === "GET" && req.url === "/_control/state")
        return json({ held: held?.identity ?? null, cancellations, released });
      if (req.method === "POST" && req.url === "/_control/release") {
        const pending = held;
        held = null;
        armed = null;
        if (pending) {
          clearTimeout(pending.timer);
          pending.forward();
        }
        return json({ released: true });
      }
      if (req.method === "POST" && req.url === "/_control/arm") {
        if (held) return fail(409);
        try {
          let raw = "";
          for await (const bytes of req) {
            raw += bytes;
            if (raw.length > 1024) return fail(413);
          }
          const body = JSON.parse(raw);
          if (Object.keys(body).length !== 1 || !UUID.test(body.commandId))
            return fail(400);
          armed = body.commandId;
          cancellations.length = 0;
          released = null;
          return json({ armed: true });
        } catch {
          return fail(400);
        }
      }
      return fail(404);
    }
    const forward = (body, identity) => {
      const cancel = /^\/commands\/executions\/([0-9a-f-]{36})\/cancel$/.exec(
        req.url ?? "",
      );
      const upstream = request(
        new URL(req.url, destination),
        {
          method: req.method,
          headers: { ...req.headers, host: destination.host },
        },
        (response) => {
          if (
            cancel &&
            held?.identity.operationId === cancel[1] &&
            cancellations.length < 128
          )
            cancellations.push({
              operationId: cancel[1],
              signed:
                typeof req.headers["x-concord-signature"] === "string" &&
                typeof req.headers["x-concord-body-sha256"] === "string",
              status: response.statusCode,
            });
          res.writeHead(response.statusCode, response.headers);
          if (identity) {
            const chunks = [];
            let bytes = 0;
            response.on("data", (chunk) => {
              bytes += chunk.length;
              if (bytes <= 8192) chunks.push(chunk);
            });
            response.on("end", () => {
              try {
                const { version, reason } = JSON.parse(Buffer.concat(chunks));
                released = {
                  ...identity,
                  status: response.statusCode,
                  version,
                  reason,
                };
              } catch {
                released = { ...identity, status: response.statusCode };
              }
            });
          }
          response.pipe(res);
          response.on("error", () => res.destroy());
        },
      );
      upstream.on("error", () => {
        if (!res.headersSent) fail(502);
        else res.destroy();
      });
      res.on("close", () => upstream.destroy());
      if (body) upstream.end(body);
      else req.pipe(upstream);
    };
    if (req.method === "POST" && req.url === "/commands/executions" && armed) {
      try {
        const chunks = [];
        let size = 0;
        for await (const bytes of req) {
          size += bytes.length;
          if (size > 1048576) return fail(413);
          chunks.push(bytes);
        }
        const raw = Buffer.concat(chunks),
          body = JSON.parse(raw.toString());
        if (body.command?.commandRequestId !== armed) return forward(raw);
        if (!UUID.test(body.executionOperationId)) return fail(400);
        if (held) return fail(503);
        const identity = {
          commandId: armed,
          operationId: body.executionOperationId,
        };
        const timer = setTimeout(() => {
          if (held?.identity === identity) held = null;
          fail(503);
        }, 45000);
        held = { identity, timer, forward: () => forward(raw, identity) };
        server.emit("held", identity);
      } catch {
        fail(400);
      }
    } else forward();
  });
  server.on("close", () => {
    if (held) clearTimeout(held.timer);
  });
  return server;
}

export async function startRunnerTransport(
  environment = process.env,
  port = 4103,
) {
  const target = new URL(environment.TARGET_RUNNER_URL);
  const listenHost = target.hostname === "runner" ? "0.0.0.0" : "127.0.0.1";
  const server = createRunnerTransport({
    target: target.href,
    token: environment.ACCEPTANCE_PROXY_TOKEN,
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, listenHost, resolve);
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await startRunnerTransport();
  } catch {
    console.error("command_acceptance_transport_refused");
    process.exitCode = 3;
  }
}
