import { createServer, request } from "node:http";
import { timingSafeEqual, createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Acceptance-only transport coordination. No adapter, signature, request body or
// runner response is replaced. Preparation credentials are streamed, not logged.
export function createRunnerTransport({
  target,
  token,
  operationIds,
  fixtureId,
  workspaceIds = [],
  recordAdmission,
}) {
  const destination = new URL(target);
  if (
    destination.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "runner"].includes(destination.hostname) ||
    !token ||
    !fixtureId ||
    !UUID.test(fixtureId) ||
    !Array.isArray(operationIds) ||
    !operationIds.length ||
    operationIds.some((id) => typeof id !== "string" || !UUID.test(id))
  )
    throw Error("private test transport required");
  const allowedOperations = new Set(operationIds);
  if (
    !Array.isArray(workspaceIds) ||
    workspaceIds.some((id) => !UUID.test(id)) ||
    (workspaceIds.length && typeof recordAdmission !== "function")
  )
    throw Error("private fixture admission journal required");
  const allowedWorkspaces = new Set(workspaceIds);
  let armed = null,
    held = null;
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
        return json({ fixtureId, held: held?.identity ?? null, cancellations });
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
          if (
            Object.keys(body).length !== 2 ||
            body.fixtureId !== fixtureId ||
            !UUID.test(body.commandId) ||
            (!allowedOperations.has(body.commandId) && !allowedWorkspaces.size)
          )
            return fail(400);
          armed = body.commandId;
          cancellations.length = 0;
          return json({ armed: true, fixtureId });
        } catch {
          return fail(400);
        }
      }
      return fail(404);
    }
    const forward = (body) => {
      const cancel = /^\/commands\/executions\/([0-9a-f-]{36})\/cancel$/.exec(
        req.url ?? "",
      );
      if (
        cancel &&
        !allowedWorkspaces.size &&
        !allowedOperations.has(cancel[1])
      )
        return fail(403);
      const upstream = request(
        new URL(req.url, destination),
        {
          method: req.method,
          headers: { ...req.headers, host: destination.host },
        },
        (response) => {
          if (
            cancel &&
            allowedOperations.has(cancel[1]) &&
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
    if (
      req.method === "POST" &&
      req.url === "/commands/executions" &&
      (armed || allowedWorkspaces.size)
    ) {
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
        if (allowedWorkspaces.size) {
          if (!allowedWorkspaces.has(body.command?.workspaceId))
            return forward(raw);
          if (
            !UUID.test(body.executionOperationId) ||
            !UUID.test(body.command?.commandRequestId)
          )
            return fail(400);
          await recordAdmission({
            fixtureId,
            workspaceId: body.command.workspaceId,
            commandId: body.command.commandRequestId,
            operationId: body.executionOperationId,
            bodyDigest: createHash("sha256").update(raw).digest("hex"),
          });
          allowedOperations.add(body.executionOperationId);
          allowedOperations.add(body.command.commandRequestId);
        } else if (
          !allowedOperations.has(body.executionOperationId) ||
          !allowedOperations.has(body.command?.commandRequestId)
        )
          return fail(403);
        if (body.command?.commandRequestId !== armed) return forward(raw);
        if (held) return fail(503);
        const identity = {
          fixtureId,
          commandId: armed,
          operationId: body.executionOperationId,
        };
        const timer = setTimeout(() => {
          if (held?.identity === identity) held = null;
          fail(503);
        }, 45000);
        held = { identity, timer, forward: () => forward(raw) };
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
  let operationIds;
  try {
    operationIds = JSON.parse(
      environment.CONCORD_ACCEPTANCE_OPERATION_IDS ?? "null",
    );
  } catch {
    operationIds = null;
  }
  const target = new URL(environment.TARGET_RUNNER_URL);
  const fixture = environment.CONCORD_PILOT_FIXTURE
    ? JSON.parse(await readFile(environment.CONCORD_PILOT_FIXTURE, "utf8"))
    : undefined;
  const { parsePilotFixture } = await import("./concord-pilot.mjs");
  if (fixture) parsePilotFixture(fixture);
  const recordAdmission = fixture
    ? async (record) => {
        const path = `/var/lib/concord/acceptance/${fixture.fixtureId}/transport/admissions.jsonl`;
        const file = await open(
          path,
          constants.O_WRONLY |
            constants.O_APPEND |
            constants.O_CREAT |
            constants.O_NOFOLLOW,
          0o600,
        );
        try {
          const info = await file.stat();
          if (
            !info.isFile() ||
            info.uid !== process.getuid() ||
            info.nlink !== 1 ||
            info.mode & 0o077
          )
            throw Error("transport_journal_untrusted");
          await file.writeFile(`${JSON.stringify(record)}\n`);
          await file.sync();
        } finally {
          await file.close();
        }
      }
    : undefined;
  const listenHost =
    environment.CONCORD_ACCEPTANCE_LISTEN_HOST ??
    (target.hostname === "runner" ? "0.0.0.0" : "127.0.0.1");
  const server = createRunnerTransport({
    target: target.href,
    token: environment.ACCEPTANCE_PROXY_TOKEN,
    fixtureId: fixture?.fixtureId ?? environment.CONCORD_ACCEPTANCE_FIXTURE_ID,
    operationIds: fixture?.operations ?? operationIds,
    workspaceIds: fixture?.workspaces ?? [],
    recordAdmission,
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
    console.error("pilot_acceptance_transport_refused");
    process.exitCode = 3;
  }
}
