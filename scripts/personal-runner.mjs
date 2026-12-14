import { spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  idSchema,
  pairRunnerSchema,
  runnerLeaseSchema,
  runnerPairingSchema,
} from "../packages/contracts/dist/index.js";

const directory = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
  "concord",
  "runners",
);

function secret(origin, id, input) {
  if (!process.env.DBUS_SESSION_BUS_ADDRESS) return;
  const command = input
    ? ["store", "--label=Concord Personal runner"]
    : ["lookup"];
  const result = spawnSync(
    "secret-tool",
    [...command, "concord-origin", origin, "concord-runner", id],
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

let lastPulseAt = 0;
function pulse({ id, privateKey }, transport, connectionId) {
  const at = Math.max(Date.now(), lastPulseAt + 1);
  lastPulseAt = at;
  return {
    id,
    connectionId,
    at,
    signature: signature(privateKey, [transport, id, connectionId, at]),
  };
}

function socketSession(device) {
  return new Promise((resolve) => {
    const socket = new WebSocket(
      device.origin.replace(/^http/, "ws") + "/api/runner-devices/socket",
      { perMessageDeflate: false },
    );
    let timer = setTimeout(finish, 8000);
    let connectionId = null;
    function send() {
      clearTimeout(timer);
      timer = setTimeout(finish, 8000);
      socket.send(JSON.stringify(pulse(device, "websocket", connectionId)));
    }
    socket.onopen = send;
    socket.onmessage = (event) => {
      clearTimeout(timer);
      try {
        const lease = runnerLeaseSchema.parse(JSON.parse(event.data));
        if (lease.state === "connected") {
          if (!connectionId) console.log("Connected via WebSocket");
          connectionId = lease.connectionId;
        }
        timer = setTimeout(send, connectionId ? 10000 : 2000);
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
  let connectionId = null;
  for (;;) {
    const response = await post(
      device.origin,
      "connect",
      pulse(device, "https", connectionId),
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
    }
    await delay(connectionId ? 10000 : 2000);
  }
}

async function run() {
  const [action, value, name] = process.argv.slice(2);
  if (
    process.platform !== "linux" ||
    !value ||
    !["pair", "connect"].includes(action)
  ) {
    console.error(
      "Linux: node scripts/personal-runner.mjs pair HTTPS_ORIGIN [NAME] | connect RUNNER_ID",
    );
    return;
  }
  const device =
    action === "pair" ? await pair(value, name) : await load(value);
  console.log(
    `Reconnect with node scripts/personal-runner.mjs connect ${device.id}`,
  );
  for (;;) {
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
await run().catch(() =>
  console.error(
    "Could not open this Runner. Check the HTTPS origin, device ID and local key storage.",
  ),
);
process.exitCode = 1;
