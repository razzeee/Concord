import { spawnSync } from "node:child_process";
import {
  createPrivateKey,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
  open,
  rename,
  unlink,
  stat,
  statfs,
} from "node:fs/promises";
import { availableParallelism, homedir, hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  idSchema,
  pairRunnerSchema,
  questionParametersSchema,
  runnerLeaseSchema,
  runnerReservation,
  runnerPairingSchema,
  sanitizeRunnerText,
} from "../packages/contracts/dist/index.js";

const version = 3;
const protocol = 1;
const release = {
  name: "werkli-personal-runner",
  platform: "linux",
  protocol,
  version,
};

function inspectRelease(path) {
  const result = spawnSync(process.execPath, [path, "--version", "--werkli"], {
    encoding: "utf8",
    timeout: 15000,
    killSignal: "SIGKILL",
  });
  if (result.status !== 0)
    throw new Error("Cannot start the Personal runner release");
  const info = JSON.parse(result.stdout);
  if (
    info.name !== release.name ||
    info.platform !== release.platform ||
    info.protocol !== protocol ||
    !Number.isSafeInteger(info.version)
  )
    throw new Error("Incompatible Personal runner release");
  return info.version;
}

async function upgrade(path) {
  const key = createPublicKey(
    await readFile(new URL("./personal-runner.pub", import.meta.url)),
  );
  const bytes = await readFile(path);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(null, bytes, key, await readFile(`${path}.sig`))
  )
    throw new Error("Invalid release signature");
  const staged = join(import.meta.dirname, ".personal-runner-next.mjs");
  const file = await open(
    staged,
    "wx",
    (await stat(import.meta.filename)).mode & 0o777,
  );
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    const target = inspectRelease(staged);
    if (target <= inspectRelease(import.meta.filename))
      throw new Error("Choose a newer Personal runner release");
    const pin = new URL("./personal-runner.pin", import.meta.url);
    if (
      lstatSync(pin, { throwIfNoEntry: false }) &&
      (await readFile(pin, "utf8")).trim() !== String(target)
    )
      throw new Error("Release does not match personal-runner.pin");
    await rename(staged, import.meta.filename);
    return target;
  } catch (error) {
    await unlink(staged);
    throw error;
  }
}

const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
const deviceId = ["connect", "prepare"].includes(process.argv[2])
  ? idSchema.safeParse(process.argv[3]).data
  : undefined;
const legacyDirectory = join(stateHome, "concord", "runners");
const werkliDirectory = join(stateHome, "werkli", "runners");
const legacyDevice =
  deviceId &&
  lstatSync(join(legacyDirectory, deviceId), { throwIfNoEntry: false });
if (
  legacyDevice &&
  lstatSync(join(werkliDirectory, deviceId), { throwIfNoEntry: false })
)
  throw new Error("The Runner ID exists in both state directories");
const directory = legacyDevice ? legacyDirectory : werkliDirectory;

function secret(origin, id, input) {
  if (!process.env.DBUS_SESSION_BUS_ADDRESS) return;
  const prefix = legacyDevice ? "concord" : "werkli";
  const command = input
    ? ["store", "--label=Werkli Personal runner"]
    : ["lookup"];
  const result = spawnSync(
    "secret-tool",
    [...command, `${prefix}-origin`, origin, `${prefix}-runner`, id],
    {
      input,
      encoding: "utf8",
      timeout: 15000,
    },
  );
  if (result.status === 0) return result.stdout.trim();
  if (result.error?.code !== "ENOENT")
    throw new Error("Cannot access the Runner keyring");
}

function signature(key, parts) {
  return sign(null, Buffer.from(JSON.stringify(parts)), key).toString(
    "base64url",
  );
}

async function post(origin, path, body) {
  return fetch(`${origin}/api/runner-devices/${path}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function pair(address, deviceName = hostname()) {
  const name = pairRunnerSchema.shape.name.parse(deviceName);
  const url = new URL(address);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error("Use an HTTPS origin");
  const origin = url.origin;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x;
  const response = await post(origin, "pair", {
    name,
    key,
    signature: signature(privateKey, ["pair", name, key]),
  });
  if (!response.ok) throw new Error("Could not request a pairing code");
  const { id, code } = runnerPairingSchema.parse(await response.json());
  await mkdir(directory, { mode: 0o700, recursive: true });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  const localKey = secret(origin, id, pem) === undefined ? pem : undefined;
  await writeFile(join(directory, id), JSON.stringify({ origin, localKey }), {
    mode: 0o600,
    flag: "wx",
  });
  console.log(
    `Runner ID: ${id}\nOpen ${origin}/-/settings/runners and enter this code within five minutes.\nPairing code: ${code}`,
  );
  return { origin, id, privateKey };
}

async function load(id) {
  const { origin, localKey } = JSON.parse(
    await readFile(join(directory, idSchema.parse(id)), "utf8"),
  );
  return {
    origin,
    id,
    privateKey: createPrivateKey(localKey ?? secret(origin, id)),
  };
}

function clean(text) {
  const key = process.env.WERKLI_RUNNER_MODEL_KEY;
  return sanitizeRunnerText(key ? text.replaceAll(key, "[redacted]") : text);
}

async function infer(device, turn) {
  const key = process.env.WERKLI_RUNNER_MODEL_KEY;
  const response = await fetch(device.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(75000),
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model: device.model,
      messages: turn.messages,
      ...(turn.actorId
        ? {
            tools: [
              {
                type: "function",
                function: {
                  name: "question",
                  description: "Ask the participant a Structured question.",
                  parameters: questionParametersSchema.toJSONSchema(),
                },
              },
            ],
          }
        : {}),
    }),
  });
  if (!response.ok) return null;
  const { choices, usage } = await response.json();
  const message = choices?.[0]?.message;
  if (turn.workspaceId) {
    const tokens = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
    const details = usage?.prompt_tokens_details;
    const cost = usage?.cost_usd;
    const report = {
      workspaceId: turn.workspaceId,
      revision: 1,
      inputTokens: tokens(usage?.prompt_tokens),
      outputTokens: tokens(usage?.completion_tokens),
      cacheReadTokens: tokens(
        details?.cached_tokens ?? usage?.cache_read_input_tokens,
      ),
      cacheWriteTokens: tokens(
        details?.cache_write_tokens ?? usage?.cache_creation_input_tokens,
      ),
      costUsd: Number.isFinite(cost) && cost >= 0 ? cost : null,
    };
    device.outbox
      .prepare("UPDATE results SET usage=? WHERE id=?")
      .run(JSON.stringify(report), turn.id);
  }
  const text = message?.content;
  const call = message?.tool_calls?.[0];
  if (
    turn.actorId &&
    !message?.function_call &&
    message.tool_calls?.length === 1 &&
    call?.type === "function" &&
    call.function?.name === "question"
  ) {
    const args = JSON.parse(call.function.arguments, (_, v) =>
      typeof v === "string" ? clean(v) : v,
    );
    return { id: turn.id, ...questionParametersSchema.parse(args) };
  }
  if (
    message?.tool_calls ||
    message?.function_call ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 64000
  )
    return null;
  return clean(text);
}

function journalPath(device, threadId, operation) {
  return join(
    directory,
    "journals",
    device.id,
    idSchema.parse(threadId),
    idSchema.parse(operation),
  );
}

function digest(device, row) {
  const path = journalPath(device, row.thread, row.operation);
  try {
    const file = join(path, "session.sqlite");
    if (lstatSync(`${file}-wal`, { throwIfNoEntry: false })?.size) return;
    return createHash("sha256")
      .update(
        JSON.stringify([
          device.id,
          row.thread,
          row.operation,
          row.task,
          row.prefix,
        ]),
      )
      .update(readFileSync(file))
      .digest("hex");
  } catch {
    return;
  }
}

async function checkResources(kind) {
  const { cpu, memoryMiB, diskMiB } = runnerReservation[kind];
  const disk = await statfs(directory);
  if (
    availableParallelism() < cpu ||
    process.availableMemory() < memoryMiB * 1048576 ||
    disk.bavail * disk.bsize < diskMiB * 1048576
  )
    throw new Error("Insufficient runner capacity");
}

async function runTurn(device, turn) {
  await checkResources("turn");
  if (!turn.actorId) return { text: await infer(device, turn) };
  const db = device.outbox;
  const resume = turn.resume;
  const previous =
    resume &&
    db
      .prepare(
        "SELECT * FROM questions WHERE thread=? AND digest=? AND consumed=0",
      )
      .get(turn.threadId, resume.digest);
  if (resume && (!previous || digest(device, previous) !== resume.digest))
    throw new Error("Missing journal");
  const operation = previous?.operation ?? turn.id;
  const storageDir = journalPath(device, turn.threadId, operation);
  if (!previous) await mkdir(storageDir, { recursive: true, mode: 0o700 });
  else if (
    !db
      .prepare("UPDATE questions SET consumed=1 WHERE digest=? AND consumed=0")
      .run(resume.digest).changes
  )
    throw new Error("Already answered");
  const prefix = previous?.prefix ?? JSON.stringify(turn.messages.slice(0, -1));
  let called = false;
  const handle = await device.openInteractivePiSession({
    provider: "openai",
    model: device.model,
    worktreeDir: storageDir,
    storageDir,
    async runnerTurn(actor, messages, _signal, answered) {
      if (actor.kind !== "user" || actor.userId !== turn.actorId)
        throw new Error("Unmatched participant");
      if (called || Boolean(previous) !== Boolean(answered))
        throw new Error("Unexpected inference");
      called = true;
      if (answered) {
        if (answered.id !== previous.id) throw new Error("Unexpected question");
        messages = answered.messages.map((message) => {
          if (message.role === "user")
            return { role: "user", content: message.content };
          if (message.role === "toolResult" && message.toolName === "question")
            return {
              role: "tool",
              tool_call_id: message.toolCallId,
              content: message.content[0].text,
            };
          const call = message.content.find(
            (block) => block.type === "toolCall",
          );
          if (call?.name !== "question") throw new Error("Unexpected tool");
          return {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: call.id,
                type: "function",
                function: {
                  name: "question",
                  arguments: JSON.stringify(call.arguments),
                },
              },
            ],
          };
        });
      }
      const result = await infer(device, {
        ...turn,
        messages: [...JSON.parse(prefix), ...messages],
      });
      if (!result) throw new Error("Invalid model response");
      return result;
    },
  });
  let pending;
  try {
    if (previous) {
      if (
        (await handle.respond(previous.task, resume.response)) !== "delivered"
      )
        throw new Error("Closed question");
    } else
      await handle.submit(turn.messages.at(-1).content, "follow-up", {
        id: turn.actorId,
        requestId: turn.id,
      });
    const deadline = Date.now() + 85000;
    for (;;) {
      if (Date.now() > deadline) throw new Error("Runner timed out");
      const view = await handle.snapshot();
      pending = view.pendingQuestions[0];
      if (pending && called) break;
      if (!view.busy && called) {
        const last = view.items.at(-1);
        if (last?.kind === "assistant" && last.text)
          return { text: clean(last.text) };
        throw new Error("No answer");
      }
      await delay(50);
    }
  } finally {
    await handle.close();
  }
  const row = {
    thread: turn.threadId,
    operation,
    task: pending.taskId,
    prefix,
  };
  const hash = digest(device, row);
  if (!hash) throw new Error("Missing checkpoint");
  const parked = { questions: pending.questions, digest: hash };
  db.prepare(
    "INSERT INTO questions (id,thread,operation,task,prefix,digest,parked) VALUES (?,?,?,?,?,?,?)",
  ).run(
    turn.id,
    row.thread,
    operation,
    row.task,
    prefix,
    hash,
    JSON.stringify(parked),
  );
}

function acceptTurn(device, lease, state) {
  if (!device.model || !lease.acceptsTurns) return;
  state.model = device.model;
  const db = device.outbox;
  if (lease.acknowledged && lease.acknowledged === state.sent)
    db.prepare(
      "UPDATE results SET acknowledged=1, text=NULL WHERE id=? AND ready=1",
    ).run(state.sent);
  if (lease.rejected && lease.rejected === state.sent) {
    db.prepare("UPDATE results SET ready=0 WHERE id=? AND acknowledged=0").run(
      state.sent,
    );
    console.error(
      "Werkli refused a result. The work remains unsynchronized on this Runner.",
    );
  }
  const turn = lease.turn;
  if (!turn || turn.model !== state.model) return;
  if (
    !db
      .prepare("INSERT OR IGNORE INTO results (id, model) VALUES (?, ?)")
      .run(turn.id, turn.model).changes
  )
    return;
  void runTurn(device, turn)
    .catch(() => ({ text: null }))
    .then((reply) => {
      if (!reply) return;
      db.prepare("UPDATE results SET ready=1, text=? WHERE id=?").run(
        reply.text,
        turn.id,
      );
    });
}

let lastPulseAt = 0;
function pulse(device, transport, connectionId, worktree, state) {
  const { id, privateKey, outbox } = device;
  const at = Math.max(Date.now(), lastPulseAt + 1);
  lastPulseAt = at;
  const { model } = state;
  const pending =
    model &&
    outbox
      .prepare(
        "SELECT id, text, usage FROM results WHERE model=? AND ready=1 AND acknowledged=0 ORDER BY rowid LIMIT 1",
      )
      .get(model);
  const result = pending && { id: pending.id, text: pending.text };
  state.sent = result?.id;
  const journals = [];
  if (model)
    for (const row of outbox
      .prepare("SELECT * FROM questions WHERE consumed=0")
      .all()) {
      if (row.id === result?.id) result.parked = JSON.parse(row.parked);
      if (digest(device, row) === row.digest) journals.push(row.digest);
    }
  if (pending?.usage) result.usage = JSON.parse(pending.usage);
  return {
    id,
    connectionId,
    at,
    model,
    result,
    ...(journals.length ? { journals } : {}),
    ...(worktree ? { worktree: true } : {}),
    signature: signature(privateKey, [
      transport,
      id,
      connectionId,
      at,
      ...(worktree ? ["worktree"] : []),
      ...(model ? [model, result ?? null] : []),
      ...(journals.length ? [journals] : []),
    ]),
  };
}

async function reportCheckout(
  { id, privateKey, origin },
  threadId,
  attemptId,
  success,
  marker,
) {
  const receipt = await post(origin, "worktrees/finish", {
    id,
    threadId,
    attemptId,
    success,
    signature: signature(privateKey, [
      "finish",
      id,
      threadId,
      attemptId,
      success,
    ]),
  });
  if (receipt.status !== 204)
    throw new Error("Could not confirm worktree completion");
  if (marker) await unlink(marker);
}

async function resendCheckouts(device) {
  for (const name of await readdir(directory)) {
    const [id, threadId, attemptId, status, extra] = name.split(".");
    if (
      id !== device.id ||
      extra !== undefined ||
      !idSchema.safeParse(threadId).success ||
      !idSchema.safeParse(attemptId).success ||
      !["finished", "failed"].includes(status)
    )
      continue;
    await reportCheckout(
      device,
      threadId,
      attemptId,
      status === "finished",
      join(directory, name),
    ).catch(() => console.error("A worktree result is still pending."));
  }
}

async function prepare(device, threadId, repository) {
  idSchema.parse(threadId);
  const source = await realpath(repository);
  const { origin, id, privateKey } = device;
  const root = join(directory, "worktrees", id);
  const path = join(root, threadId);
  if (path.startsWith(`${source}/`))
    throw new Error("Choose a separate worktree root");
  const attemptId = randomUUID();
  let denied = false;
  let success = false;
  try {
    const response = await post(origin, "worktrees", {
      id,
      threadId,
      attemptId,
      signature: signature(privateKey, ["reserve", id, threadId, attemptId]),
    });
    if (response.status !== 204) {
      denied = [400, 403, 409].includes(response.status);
      throw new Error("Worktree request denied");
    }
    await checkResources("worktree");
    await checkout(root, path, source);
    success = true;
  } finally {
    if (!denied) {
      const marker = join(
        directory,
        `${id}.${threadId}.${attemptId}.${success ? "finished" : "failed"}`,
      );
      const saved = await writeFile(marker, "", { mode: 0o600, flag: "wx" })
        .then(() => marker)
        .catch(() => null);
      await reportCheckout(device, threadId, attemptId, success, saved).catch(
        () => {
          console.error(
            saved
              ? "Reconnect this runner to confirm worktree completion."
              : "Could not save or send the worktree result. Check the original work before retiring this runner.",
          );
        },
      );
    }
  }
  console.log(path);
}

async function checkout(root, path, source) {
  await mkdir(root, { mode: 0o700, recursive: true });
  await mkdir(path, { mode: 0o700 });
  function git(...args) {
    const result = spawnSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd: path,
        timeout: 120000,
        stdio: "ignore",
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_ALLOW_PROTOCOL: "file",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
    if (result.status !== 0) throw new Error("Could not create the worktree");
  }
  git("init", "--template=");
  git(
    "fetch",
    "--depth=1",
    "--no-tags",
    "--no-recurse-submodules",
    source,
    "HEAD",
  );
  git("checkout", "--detach", "FETCH_HEAD");
}

function socketSession(device) {
  return new Promise((resolve) => {
    const state = {};
    const socket = new WebSocket(
      device.origin.replace(/^http/, "ws") + "/api/runner-devices/socket",
      { perMessageDeflate: false },
    );
    let timer = setTimeout(finish, 8000);
    let connectionId = null;
    let worktree = false;
    function send() {
      clearTimeout(timer);
      timer = setTimeout(finish, 8000);
      socket.send(
        JSON.stringify(
          pulse(device, "websocket", connectionId, worktree, state),
        ),
      );
    }
    socket.onopen = send;
    socket.onmessage = (event) => {
      clearTimeout(timer);
      try {
        const lease = runnerLeaseSchema.parse(JSON.parse(event.data));
        if (lease.state === "connected") {
          if (!connectionId) console.log("Connected via WebSocket");
          connectionId = lease.connectionId;
          acceptTurn(device, lease, state);
          if (!worktree && device.git && lease.acceptsWorktree) {
            worktree = true;
            timer = setTimeout(send, 10);
            return;
          }
        }
        timer = setTimeout(
          send,
          state.model ? 1000 : connectionId ? 10000 : 2000,
        );
      } catch {
        finish();
      }
    };
    function finish(code) {
      clearTimeout(timer);
      socket.onopen = null;
      socket.onmessage = null;
      socket.off("close", finish);
      socket.terminate();
      resolve(
        code === 4003 ? "denied" : connectionId ? "reconnect" : "fallback",
      );
    }
    socket.on("error", () => socket.terminate());
    socket.once("close", finish);
  });
}

async function poll(device) {
  const state = {};
  let connectionId = null;
  let worktree = false;
  for (;;) {
    const response = await post(
      device.origin,
      "connect",
      pulse(device, "https", connectionId, worktree, state),
    );
    if (response.status === 403) {
      if (!connectionId) return "denied";
      connectionId = null;
      continue;
    }
    if (!response.ok) return "reconnect";
    const lease = runnerLeaseSchema.parse(await response.json());
    if (lease.state === "connected") {
      if (!connectionId) console.log("Connected via HTTPS");
      connectionId = lease.connectionId;
      acceptTurn(device, lease, state);
      if (!worktree && device.git && lease.acceptsWorktree) {
        worktree = true;
        await delay(10);
        continue;
      }
    }
    await delay(state.model ? 1000 : connectionId ? 10000 : 2000);
  }
}

async function run() {
  const [action, value, name] = process.argv.slice(2);
  if (action === "--version") {
    const legacyInstaller =
      version === 3 &&
      !value &&
      import.meta.filename ===
        join(import.meta.dirname, ".personal-runner-next.mjs");
    console.log(
      JSON.stringify(
        legacyInstaller
          ? { ...release, name: "concord-personal-runner" }
          : release,
      ),
    );
    return 0;
  }
  if (process.platform === "linux" && action === "upgrade" && value && !name) {
    try {
      const target = await upgrade(value);
      console.log(
        `Installed Personal runner ${target}. Reconnect with the same Runner ID.`,
      );
      return 0;
    } catch (error) {
      console.error("Upgrade failed:", error.message);
      return 1;
    }
  }
  if (
    process.platform === "linux" &&
    action === "prepare" &&
    value &&
    name &&
    process.argv[5]
  ) {
    try {
      await prepare(await load(value), name, process.argv[5]);
      return 0;
    } catch {
      console.error(
        "Could not prepare the worktree. Check access, the local repository and disk space, then request a new worktree.",
      );
    }
    return;
  }
  if (
    process.platform !== "linux" ||
    !value ||
    !["pair", "connect"].includes(action)
  ) {
    console.error(
      "Linux: node scripts/personal-runner.mjs pair HTTPS_ORIGIN [NAME] | connect RUNNER_ID | prepare RUNNER_ID THREAD_ID PATH | --version | upgrade RELEASE",
    );
    return;
  }
  let openInteractivePiSession;
  if (process.env.WERKLI_RUNNER_MODEL && process.env.WERKLI_RUNNER_MODEL_URL) {
    const agents = await import("../packages/agents/dist/interactive.js").catch(
      () => null,
    );
    if (typeof agents?.openInteractivePiSession !== "function") {
      console.error(
        "Could not load the agent package. Run pnpm --filter @werkli/agents... build before connecting.",
      );
      return 1;
    }
    openInteractivePiSession = agents.openInteractivePiSession;
  }
  const device =
    action === "pair" ? await pair(value, name) : await load(value);
  device.git = spawnSync("git", ["--version"], { timeout: 2000 }).status === 0;
  if (openInteractivePiSession) {
    device.openInteractivePiSession = openInteractivePiSession;
    const url = new URL(process.env.WERKLI_RUNNER_MODEL_URL);
    if (
      url.origin === device.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ))
    )
      throw new Error("Invalid model endpoint");
    url.pathname = `${url.pathname.replace(/\/$/, "")}/chat/completions`;
    device.endpoint = url;
    device.model = process.env.WERKLI_RUNNER_MODEL;
    const path = join(directory, `${device.id}.sqlite`);
    await (await open(path, "a", 0o600)).close();
    device.outbox = new DatabaseSync(path);
    device.outbox.exec(`CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY, thread TEXT NOT NULL, operation TEXT NOT NULL, task TEXT NOT NULL,
      prefix TEXT NOT NULL, digest TEXT UNIQUE NOT NULL, parked TEXT NOT NULL, consumed INTEGER NOT NULL DEFAULT 0
    )`);
    device.outbox.exec(`CREATE TABLE IF NOT EXISTS results (
      id TEXT PRIMARY KEY, model TEXT NOT NULL, text TEXT,
      ready INTEGER NOT NULL DEFAULT 0, acknowledged INTEGER NOT NULL DEFAULT 0
    )`);
    device.outbox.exec(`CREATE TRIGGER IF NOT EXISTS ready_question
      AFTER INSERT ON questions BEGIN
        UPDATE results SET ready=1 WHERE id=NEW.id;
      END`);
    if (
      !device.outbox
        .prepare(
          "SELECT 1 FROM pragma_table_info('results') WHERE name='usage'",
        )
        .get()
    )
      device.outbox.exec("ALTER TABLE results ADD COLUMN usage TEXT");
    if (
      device.outbox.prepare("SELECT 1 FROM results WHERE acknowledged=0").get()
    )
      console.error(
        "This Runner has unsynchronized work. Check the original thread before continuing.",
      );
  }
  console.log(
    `Reconnect with node scripts/personal-runner.mjs connect ${device.id}`,
  );
  for (;;) {
    await resendCheckouts(device).catch(() =>
      console.error("A worktree result is still pending."),
    );
    const result = await socketSession(device);
    if (
      result === "denied" ||
      (result === "fallback" &&
        (await poll(device).catch(() => "reconnect")) === "denied")
    ) {
      console.error("Connection denied. Check the device in Account settings.");
      return;
    }
    console.error("Connection lost. Retrying in five seconds.");
    await delay(5000);
  }
}
process.exitCode =
  (await run().catch(() =>
    console.error(
      "Could not open this Runner. Check the HTTPS origin, device ID and local key storage.",
    ),
  )) ?? 1;
