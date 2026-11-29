import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:https";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import tls from "node:tls";
import { expect, test } from "vitest";
import { commandExecutionRequestSchema, commandLimits, commandObjectPrefix, commandRequestSchema, digestCommandRequest } from "@concord/contracts";
import { createDestinationReader } from "./command-destination.js";

test.runIf(process.env.CONCORD_DESTINATION_NODE_IMAGE)("network-none command reads only the reviewed HTTPS origin and cannot reuse the grant after exit", async () => {
  const root = await mkdtemp(join(tmpdir(), "scoped-https-"));
  const socket = join(root, "destination.sock");
  const ca = tls.getCACertificates("default");
  const databasePath = join(root, "journal.sqlite");
  let db = new DatabaseSync(databasePath);
  const certPath = join(root, "tls.crt"), keyPath = join(root, "tls.key");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyPath, "-out", certPath], { stdio: "ignore" });
  const cert = await readFile(certPath, "utf8"), key = await readFile(keyPath);
  tls.setDefaultCACertificates([...ca, cert]);
  const hits: number[] = [0, 0];
  const servers = hits.map((_, i) => createServer({ key, cert }, (_request, reply) => {
    hits[i]!++;
    reply.end("package manifest");
  }));
  const peer = spawn("cargo", ["test", "--locked", "--manifest-path", "supervisor/Cargo.toml", "destination_test_peer", "--",
    "--ignored", "--nocapture"], { env: { ...process.env, DESTINATION_TEST_SOCKET: socket }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  const nextLine = async (prefix: string) => {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("destination peer exited");
      if (line.value.startsWith(prefix)) return line.value.slice(prefix.length);
    }
  };
  try {
    const origins = await Promise.all(servers.map(async server => {
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing HTTPS address");
      return `https://127.0.0.1:${address.port}`;
    }));
    await nextLine("destination-ready");
    const command = { executable: "node", workingDirectory: ".", arguments: ["-e", `
      const net = require('node:net');
      async function read(url) {
        const connection = net.connect('/destination.sock');
        connection.write(url + '\\n');
        let reply = '';
        for await (const bytes of connection) reply += bytes;
        return JSON.parse(reply);
      }
      (async () => {
        // The broker is the only network path: ordinary IP access to the
        // second (live) server must also fail inside the command namespace.
        try { await fetch(process.argv[1], { signal: AbortSignal.timeout(2000) }); throw Error('unexpected network access'); }
        catch (e) { if (!['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH'].includes(e.cause?.code)) throw e; }
        const denied = await read(process.argv[1]);
        const allowed = await read(process.argv[2]);
        console.log(JSON.stringify([denied.status, allowed.status, Buffer.from(allowed.bytes).toString()]));
      })().catch(error => { console.error(error); process.exitCode = 1; });`,
      origins[1]!, origins[0]! ] };
    const id = crypto.randomUUID();
    const input = commandRequestSchema.parse({ version: "command-request-v1", workspaceId: id, analysisSessionId: id, attemptId: id,
      commandRequestId: id, generation: 1, command, sources: ["context", "code"].map(kind => ({ kind, availability: "unavailable",
        connectionId: null, sourceGeneration: null, revision: null, snapshotId: null })), limits: commandLimits, network: "none", secrets: [], resultContractVersion: "command-result-v1" });
    const commandDigest = await digestCommandRequest(input);
    const request = commandExecutionRequestSchema.parse({ version: "command-execution-v1", requestOperationId: id, executionOperationId: id,
      executionId: id, command: input, commandDigest, reviewId: id, policyDecisionId: id, policy: { outcome: "approval_required", ruleId: "command.local-tool-review",
        policyVersion: "command-policy-v1", reason: "local_tool_requires_review", limits: commandLimits }, objectPrefix: commandObjectPrefix(id, id, id, id),
      destinationGrant: { origin: origins[0], commandDigest, reviewId: id, operationId: id, expiresAt: new Date(Date.now() + 60_000).toISOString() } });
    const podman = ["run", "--rm", "--pull=never", "--network=none", "--cap-drop=ALL", "--read-only", "--security-opt=no-new-privileges",
      "--security-opt=label=disable", "--userns=keep-id", "-v", `${socket}:/destination.sock:ro`, process.env.CONCORD_DESTINATION_NODE_IMAGE!];
    const child = spawn("podman", [...podman, command.executable, ...command.arguments], { stdio: ["ignore", "pipe", "inherit"] });
    const exit = once(child, "exit");
    let output = "";
    child.stdout.on("data", bytes => { output += bytes; });
    const read = createDestinationReader(db);
    const signal = new AbortController().signal;
    expect(await read({ ...request, commandDigest: "0".repeat(64) }, origins[0]!, signal)).toEqual({ status: 403 });
    expect(await read({ ...request, executionOperationId: crypto.randomUUID() }, origins[0]!, signal)).toEqual({ status: 403 });
    expect(await read({ ...request, destinationGrant: { ...request.destinationGrant!, expiresAt: new Date(0).toISOString() } },
      origins[0]!, signal)).toEqual({ status: 403 });
    for (const url of [origins[1], origins[0]]) {
      peer.stdin.write("next\n");
      const pending = JSON.parse(await nextLine("destination-request "));
      expect(pending.url).toBe(url);
      const response = await read(request, pending.url, new AbortController().signal);
      peer.stdin.write(JSON.stringify({ id: pending.id, ...response }) + "\n");
    }
    expect((await exit)[0]).toBe(0);
    expect(JSON.parse(output)).toEqual([403, 200, "package manifest"]);
    const stopped = once(peer, "exit");
    peer.stdin.end("exit\n");
    expect((await stopped)[0]).toBe(0);
    // The old socket inode is still mounted for this probe, but no listener
    // survives. A replacement runner also sees the durable consumption.
    expect(execFileSync("podman", [...podman, "node", "-e", `require('node:net').connect('/destination.sock')
      .on('connect',()=>process.exit(1)).on('error',e=>console.log(e.code))`], { encoding: "utf8" }).trim()).toBe("ECONNREFUSED");
    db.close(); db = new DatabaseSync(databasePath);
    expect(await createDestinationReader(db)(request, origins[0]!, new AbortController().signal)).toEqual({ status: 403 });
    expect(hits).toEqual([1, 0]);
    console.info("HTTPS hits", { approved: hits[0], other: hits[1], replay: 403 });
  } finally {
    peer.stdin.end();
    for (const server of servers) server.close();
    tls.setDefaultCACertificates(ca);
    db.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
