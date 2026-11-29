import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import tls from "node:tls";

for (const scenario of ["HTTPS", "secret success", "secret failure", "secret workspace isolation"]) test(`the browser-reviewed command spends its own ${scenario} grant through the worker and runner`, async ({ page, browser, baseURL }) => {
  const secret = scenario.startsWith("secret");
  const expectedExit = scenario === "secret failure" ? 17 : 0;
  const env = process.env, workspace = env.COMMAND_DESTINATION_WORKSPACE, image = env.CONCORD_DESTINATION_NODE_IMAGE;
  const isolation = scenario === "secret workspace isolation";
  const workspaceB = env.COMMAND_SECOND_WORKSPACE;
  test.skip(isolation && !workspaceB, "Requires a second indexed workspace with the same requester and reviewer");
  if (isolation) expect(workspaceB).not.toBe(workspace);
  test.skip(secret && !env.CONCORD_SECRET_TEST_PEER, "Requires a supervisor test executable compatible with the Node image");
  test.skip(!workspace || !image || !env.COMMAND_SCOPE_DATABASE || env.COMMAND_SCOPE_DATABASE !== env.DATABASE_URL ||
    !env.COMMAND_BOUND_WORKER_PORT || !env.RUNNER_VERIFICATION_TOKEN, "Requires a disposable indexed workspace, API, and exclusive worker database");
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "reviewed-https-"));
  const req = createRequire(`${process.cwd()}/apps/worker/package.json`);
  const { startWorker } = await import(`${process.cwd()}/apps/worker/dist/service.js`);
  const { createCommandRunnerClient } = await import(`${process.cwd()}/apps/worker/dist/commands.js`);
  const runner = `${process.cwd()}/apps/runner/dist`;
  const { createRunnerApp } = await import(`${runner}/app.js`);
  const { createCommandRuntime } = await import(`${runner}/command-runtime.js`);
  const { createCommandPool } = await import(`${runner}/command-pool.js`);
  const { runtimeBinding, inventory, attestationFixture, podmanContainerFixture } = await import(`${runner}/command-runtime-fixtures.js`);
  const { createDestinationReader } = await import(`${runner}/command-destination.js`);
  const { digestCommandRequest } = await import(req.resolve("@concord/contracts"));
  const { createDeterministicCommandAnalysisAdapter } = await import(req.resolve("@concord/agents"));
  const cert = join(root, "cert.pem"), key = join(root, "key.pem");
  const hits = [0, 0], challenge = randomUUID(), trusted = tls.getCACertificates("default");
  const cleanup: Array<() => unknown> = [];
  try {
    const origins: string[] = [];
    if (!secret) {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
      const credentials = { cert: await readFile(cert, "utf8"), key: await readFile(key) };
      tls.setDefaultCACertificates([...trusted, credentials.cert]);
      origins.push(...await Promise.all(hits.map(async (_, i) => {
        const server = createServer(credentials, (_request, reply) => { hits[i]!++; reply.end(challenge); });
        server.listen(0, "127.0.0.1"); await once(server, "listening");
        cleanup.push(() => server.close());
        return `https://127.0.0.1:${(server.address() as { port: number }).port}`;
      })));
    }
    const secretName = "PACKAGE_READ_TOKEN", secretRoot = join(root, "secrets");
    const scope = secret ? secretName : origins[0];
    if (secret) {
      await mkdir(join(secretRoot, workspace!), { recursive: true });
      await writeFile(join(secretRoot, workspace!, secretName), challenge, { mode: 0o400 });
    }
    const command = { executable: "node", workingDirectory: ".", arguments: secret ? ["-e", `
      const value = require('node:fs').readFileSync(process.env.CONCORD_SECRET_FILE);
      console.log(value.toString()); console.error(value.toString());
      const matches = require('node:crypto').createHash('sha256').update(value).digest('hex') === process.argv[1];
      process.exitCode = matches ? Number(process.argv[2]) : 91;`,
      createHash("sha256").update(challenge).digest("hex"), String(expectedExit)] : ["-e", `
      async function read(url) {
        const socket = require('node:net').connect(process.env.CONCORD_DESTINATION_SOCKET);
        socket.write(url + '\\n');
        let reply = ''; for await (const chunk of socket) reply += chunk;
        return JSON.parse(reply);
      }
      (async () => {
        const denied = await read(process.argv[1]), allowed = await read(process.argv[2]);
        console.log(JSON.stringify({ operation: process.env.CONCORD_EXECUTION_OPERATION_ID, denied: denied.status,
          allowed: allowed.status, content: Buffer.from(allowed.bytes).toString() }));
      })().catch(e => { console.error(e); process.exitCode = 1; });`, origins[1], origins[0]] };
    const fixture = createDeterministicCommandAnalysisAdapter();
    const adapter = { ...fixture, async *analyze(input, signal) {
      if (!input.commandOutcome) yield { sequence: 1, type: "command", command };
      else yield* fixture.analyze(input, signal);
    } };
    const socket = join(root, "destination.sock");
    const peer = secret ? undefined : spawn("cargo", ["test", "--locked", "--manifest-path", "apps/runner/supervisor/Cargo.toml", "destination_test_peer",
      "--", "--ignored", "--nocapture"], { env: { ...env, DESTINATION_TEST_SOCKET: socket }, stdio: ["pipe", "pipe", "inherit"] });
    cleanup.push(() => { if (peer && !peer.stdin.writableEnded) peer.stdin.end("exit\n"); });
    const lines = peer && createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
    const next = async (prefix: string) => {
      for (;;) {
        const line = await lines!.next();
        if (line.done) throw Error("supervisor peer exited");
        if (line.value.startsWith(prefix)) return line.value.slice(prefix.length);
      }
    };
    if (peer) await next("destination-ready");
    const imageDigest = execFileSync("podman", ["image", "inspect", "--format", "{{.Digest}}", image!], { encoding: "utf8" }).trim();
    const pool = await createCommandPool(join(root, "pool"), inventory, async () => true);
    cleanup.push(() => pool.close());
    await pool.verify();
    const identity = async () => ({ engineKind: "rootless-podman", version: "5.8.4", runtime: "crun-1.28" });
    const binding = await runtimeBinding(root, pool, identity);
    let container, configuration, exitCode, launched = 0, responses = 0, stdout = "", stderr = "", startedAt;
    const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
    // Substitute host activation and supervisor control transport. The actual
    // runtime collector polls the socket requests and authorizes each HTTPS read.
    const podman = { identity, image: async () => imageDigest, inspect: async () => container ?? null,
      create: async spec => { container = { ...podmanContainerFixture(spec), Image: imageDigest }; return container.Id; },
      start: async () => {}, remove: async () => { container = null; },
      control: async (_name, input) => {
        if (input.action === "attest") return attestationFixture(input);
        if (input.action === "fence-unconfigured") return Buffer.from(JSON.stringify({
          state: configuration?.operation === input.operation ? "configured" : "not_configured",
        }));
        if (input.action === "configure") {
          configuration = input; launched++; startedAt = new Date().toISOString();
          if (secret) {
            const output = execFileSync("podman", ["run", "--rm", "-i", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
              "--security-opt=no-new-privileges", "--security-opt=label=disable", "--userns=keep-id",
              "-v", `${env.CONCORD_SECRET_TEST_PEER}:/peer:ro`, image!, "/peer", "secret_execution_peer", "--ignored", "--nocapture"],
              { input: JSON.stringify(input), encoding: "utf8", timeout: 30_000 });
            expect(output).not.toContain(challenge);
            expect(output).toContain(`secret-fd-closed exit=${expectedExit}`);
            exitCode = expectedExit;
            return Buffer.from('{"accepted":true}');
          }
          const child = spawn("podman", ["run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--security-opt=label=disable", "--userns=keep-id", "-v", `${socket}:/destination.sock:ro`,
            "-e", "CONCORD_DESTINATION_SOCKET=/destination.sock", "-e", `CONCORD_EXECUTION_OPERATION_ID=${input.operation}`,
            image!, input.command.executable, ...input.command.arguments], { stdio: ["ignore", "pipe", "pipe"] });
          child.stdout.on("data", b => { stdout += b; });
          child.stderr.on("data", b => { stderr += b; });
          child.once("close", code => { exitCode = code; peer!.stdin.end("exit\n"); });
        }
        if (input.action === "status") {
          const base = { version: configuration.version, operation: configuration.operation, configurationDigest: configuration.configurationDigest };
          if (exitCode === undefined) {
            if (responses >= 2) return Buffer.from(JSON.stringify({ ...base, state: "running" }));
            peer!.stdin.write("next\n");
            return Buffer.from(JSON.stringify({ ...base, state: "running", destinationRequest: JSON.parse(await next("destination-request ")) }));
          }
          return Buffer.from(JSON.stringify({ ...base, state: "terminal", reason: "process_exited", exitCode, signal: null, startedAt,
            completedAt: new Date().toISOString(), stdoutBytes: Buffer.byteLength(stdout), stderrBytes: Buffer.byteLength(stderr),
            stdoutChecksum: hash(stdout), stderrChecksum: hash(stderr), diffBytes: 0, diffChecksum: hash(""), changedFiles: { complete: true, files: [] } }));
        }
        if (input.action === "destination-response") { responses++; peer!.stdin.write(JSON.stringify(input.destinationResponse) + "\n"); }
        if (input.action === "read-artifact") return Buffer.from(input.artifact === "stdout" ? stdout : stderr).subarray(input.offset);
        return Buffer.from('{"accepted":true}');
      } };
    const sources = { recoverExecution: async body => ({ executionOperationId: body.executionOperationId, descriptorDigest: hash("source fixture"),
      sources: body.command.sources.filter(pin => pin.kind === "code" && pin.availability === "available").map(pin => ({ ...pin, path: root })) }),
      fence: async () => {}, cleanup: async () => "completed", lock: async (_id, fn) => fn() };
    const objects = new Map();
    const runtime = await createCommandRuntime({ root, secretRoot, pool, ready: async () => true, image: `local/node@${imageDigest}`, podman, sources,
      store: { bucket: "test-output", put: async (key, bytes) => objects.set(key, bytes), get: async ref => objects.get(ref.key) }, ...binding });
    cleanup.push(() => runtime.close());
    const signingKey = { keyId: "v1", key: env.RUNNER_SIGNING_KEY };
    const app = await createRunnerApp({ checkoutRoot: root, token: env.RUNNER_TOKEN, logger: false, commands: {
      engineGuard: binding.engineGuard, runtime, sources, signingKeys: { v1: signingKey.key },
      verifyDecision: async (id, operationId, signedBodyDigest) => (await fetch(new URL(`/api/internal/command-policy-decisions/${id}/verify`, env.INTERNAL_API_URL),
        { method: "POST", headers: { authorization: `Bearer ${env.RUNNER_VERIFICATION_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ operationId, signedBodyDigest }) })).json() } });
    const runnerUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => app.close());
    const client = createCommandRunnerClient(runnerUrl, env.RUNNER_TOKEN, signingKey);
    const stop = await startWorker(env.DATABASE_URL, Number(env.COMMAND_BOUND_WORKER_PORT), { encryptionKey: env.REPOSITORY_ENCRYPTION_KEY,
      analysisAdapter: adapter, commandRunner: client, resolver: async () => { throw Error("unexpected repository synchronization"); } });
    cleanup.push(stop);
    const headers = { origin: new URL(baseURL!).origin };
    const login = async (http, email) => expect((await http.post("/api/auth/login", { headers, data: { email, password: env.COMMAND_ACCESS_PASSWORD } })).ok()).toBe(true);
    await login(page.request, env.COMMAND_ACCESS_OWNER);
    const reviewer = await browser.newContext({ baseURL, viewport: page.viewportSize()! });
    cleanup.push(() => reviewer.close());
    await login(reviewer.request, env.COMMAND_ACCESS_REVIEWER);
    const view = await reviewer.newPage();
    async function approve(workspaceId: string) {
      const api = `/api/workspaces/${workspaceId}`;
      expect((await page.request.put(`${api}/command-access-policy`, { headers, data: { destinations: secret ? [] : [scope], secretNames: secret ? [scope] : [] } })).ok()).toBe(true);
      const response = await page.request.post(`${api}/analysis-sessions`, { headers, data: { origin: { kind: "task", taskId: randomUUID() },
        instruction: "Read the approved manifest", capabilities: ["core"] } });
      expect(response.ok()).toBe(true);
      const { session } = await response.json();
      const path = `/workspaces/${workspaceId}/sessions/${session.id}`;
      const detail = async () => (await (await page.request.get(`${api}/analysis-sessions/${session.id}`)).json()).commands[0];
      await page.goto(path);
      if (secret) await page.getByLabel("Access type").selectOption("secret");
      await page.getByLabel(secret ? "Secret name (never its value)" : "Requested HTTPS origin").fill(scope);
      await page.getByRole("button", { name: `Request ${secret ? "secret" : "destination"} access` }).click();
      await view.goto(path);
      await expect(view.getByRole("region", { name: secret ? "Secret approval scope" : "Destination approval scope" })).toContainText(scope);
      await expect(view.locator('[aria-label="Command receipt"] pre').first()).toHaveText(JSON.stringify(["node", ...command.arguments], null, 2));
      const approved = view.waitForResponse(r => r.url().endsWith("/approve") && r.request().method() === "POST");
      await view.getByRole("button", { name: "Approve command" }).click();
      const approval = await approved;
      expect(approval.ok()).toBe(true);
      const { expectedDigest: digest, expectedDestination, expectedSecretName } = approval.request().postDataJSON();
      expect(secret ? expectedSecretName : expectedDestination).toBe(scope);
      const { review } = await approval.json();
      expect(review.commandDigest).toBe(digest);
      const queued = await detail();
      const operation = queued.audit.find(event => event.action === "command.review_approved" && event.metadata.reviewId === review.id).metadata.operationId;
      const executionId = queued.execution.id;
      return { executionId, operation, digest, review, detail };
    }
    const denied = isolation ? await approve(workspaceB!) : undefined;
    if (denied) {
      await expect.poll(async () => (await denied.detail()).status, { timeout: 120_000 }).toBe("failed");
      const receipt = await denied.detail();
      expect(receipt.execution.result).toMatchObject({ executionOperationId: denied.operation, commandDigest: denied.digest,
        reason: "sandbox_setup_failed", cleanup: "completed", outputWithheld: "secret", exitCode: null });
      expect(JSON.stringify(receipt)).not.toContain(challenge);
      expect(launched).toBe(0);
      expect(objects.size).toBe(0);
    }
    const { executionId, operation, digest, review, detail } = await approve(workspace!);
    await expect.poll(async () => (await detail()).status, { timeout: 120_000 }).toBe("completed");
    await view.reload();
    const result = (await detail()).execution;
    expect(result).toMatchObject({ id: executionId, result: { commandDigest: digest, executionOperationId: operation, exitCode: expectedExit } });
    if (secret) {
      expect(result.result).toMatchObject({ outputWithheld: "secret", cleanup: "completed", stdout: { artifact: null, head: "", tail: "" },
        stderr: { artifact: null, head: "", tail: "" }, diff: null, changedFiles: { complete: false, files: [] } });
      expect(objects.size).toBe(0);
      expect(JSON.stringify(await detail())).not.toContain(challenge);
    } else expect(JSON.parse(result.result.stdout.head)).toEqual({ operation, denied: 403, allowed: 200, content: challenge });
    const db = new DatabaseSync(pool.databasePath);
    try {
      const { body } = db.prepare("select body from executions where id=?").get(operation);
      const envelope = JSON.parse(body);
      const grant = { reviewId: review.id, operationId: operation, commandDigest: digest };
      expect(envelope).toMatchObject({ executionId, reviewId: review.id, commandDigest: digest,
        ...(secret ? { secretGrant: { ...grant, name: secretName, executionId } } : { destinationGrant: { ...grant, origin: scope } }) });
      expect(await digestCommandRequest(envelope.command)).toBe(digest);
      if (denied) {
        const b = JSON.parse(db.prepare("select body from executions where id=?").get(denied.operation).body);
        expect(b).toMatchObject({ command: { workspaceId: workspaceB }, secretGrant: { name: secretName, reviewId: denied.review.id,
          operationId: denied.operation, executionId: denied.executionId, commandDigest: denied.digest } });
        expect(envelope.command.workspaceId).toBe(workspace);
        const body = JSON.stringify({ ...b, secretGrant: envelope.secretGrant });
        const route = "/commands/executions";
        const { signCommandRequest } = req("@concord/commands/protocol");
        const reply = await fetch(new URL(route, runnerUrl), { method: "POST", body, headers: { authorization: `Bearer ${env.RUNNER_TOKEN}`,
          "content-type": "application/json", ...signCommandRequest({ ...b, method: "POST", route, body }, signingKey) } });
        expect(reply.status).toBe(400);
        expect(await reply.json()).toMatchObject({ error: { code: "invalid_request" } });
        console.info("Cross-workspace approval", { workspaceB, executionB: denied.executionId, launchesB: 0, substitutedGrantStatus: reply.status });
      }
      if (secret) {
        const { createSecretDelivery } = await import(`${runner}/command-secret.js`);
        await expect(createSecretDelivery(db, secretRoot)(envelope, () => Promise.resolve())).rejects.toThrow("command_secret_unavailable");
        expect(db.prepare("select execution,operation,digest,review from secret_uses").all()).toEqual([{ execution: executionId, operation, digest, review: review.id }]);
      } else {
        expect(db.prepare("select operation,digest,review from destination_uses").all()).toEqual([{ operation, digest, review: review.id }]);
        expect(await createDestinationReader(db)(envelope, origins[0], new AbortController().signal)).toEqual({ status: 403 });
      }
      expect(await client.execute(envelope)).toEqual(result.result);
    } finally { db.close(); }
    expect(launched).toBe(1);
    expect(hits).toEqual([secret ? 0 : 1, 0]);
    console.info(`Reviewed ${scenario} execution`, { operation, executionId, digest, launches: launched, exitCode: expectedExit, hits, replayDenied: true });
  } finally {
    try { for (const close of cleanup.reverse()) await close(); }
    finally { tls.setDefaultCACertificates(trusted); await rm(root, { recursive: true, force: true }); }
  }
});
