#!/usr/bin/env node
import { lstat, readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createCommandPodman } from "../apps/runner/dist/command-podman.js";
import { readCommandPoolInventory } from "../apps/runner/dist/command-pool.js";
import {
  bootstrapCommandPool,
  finalizeCommandPool,
  parseBootstrapRequest,
} from "../apps/runner/dist/command-bootstrap.js";

async function readBootstrapRequest(path) {
  for (
    let current = path;
    current;
    current = current.substring(0, current.lastIndexOf("/"))
  ) {
    const stat = await lstat(current);
    if (stat.uid !== 0 || stat.mode & 0o022 || stat.isSymbolicLink())
      throw new Error("command_bootstrap_request_untrusted");
  }
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 4096 ||
    (await realpath(path)) !== path
  )
    throw new Error("command_bootstrap_request_untrusted");
  return JSON.parse(await readFile(path, "utf8"));
}

async function operatorClient(identity) {
  const socket = `/run/user/${identity.serviceUid}/podman/podman.sock`;
  const stat = await lstat(socket);
  if (
    !stat.isSocket() ||
    stat.uid !== identity.serviceUid ||
    stat.gid !== identity.serviceGid ||
    stat.mode & 0o007 ||
    (await realpath(socket)) !== socket
  )
    throw new Error("command_bootstrap_socket_untrusted");
  for (
    let current = socket.substring(0, socket.lastIndexOf("/"));
    current;
    current = current.substring(0, current.lastIndexOf("/"))
  ) {
    const parent = await lstat(current);
    if (
      !parent.isDirectory() ||
      ![0, identity.serviceUid].includes(parent.uid) ||
      parent.mode & 0o022 ||
      parent.isSymbolicLink()
    )
      throw new Error("command_bootstrap_socket_untrusted");
  }
  const client = createCommandPodman(socket);
  await client.identity();
  return client;
}

try {
  const [action, rootOption, rootPath, inputOption, inputPath, ...extra] =
    process.argv.slice(2);
  if (
    rootOption !== "--root" ||
    !rootPath ||
    !inputPath ||
    extra.length ||
    !(
      (action === "bootstrap" && inputOption === "--request") ||
      (action === "finalize-pool" && inputOption === "--inventory")
    )
  )
    throw new Error(
      "usage: bootstrap --root <path> --request <file> | finalize-pool --root <path> --inventory <file>",
    );
  const root = resolve(rootPath);
  const input = resolve(inputPath);
  const identity =
    action === "bootstrap"
      ? parseBootstrapRequest(await readBootstrapRequest(input))
      : await readCommandPoolInventory(input);
  if (
    (await realpath(root)) !== root ||
    process.getuid() !== identity.serviceUid ||
    process.getgid() !== identity.serviceGid
  )
    throw new Error("command_bootstrap_identity_conflict");
  const client = await operatorClient(identity);
  const state =
    action === "bootstrap"
      ? await bootstrapCommandPool(root, identity, client)
      : await finalizeCommandPool(
          root,
          await readCommandPoolInventory(input),
          client,
        );
  console.log(JSON.stringify(state));
} catch (error) {
  console.error(
    error instanceof Error && /^(command_[a-z_]+|usage:)/.test(error.message)
      ? error.message
      : "command_runtime_setup_failed",
  );
  process.exitCode = 1;
}
