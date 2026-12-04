import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLocalImages } from "./images.mjs";

test("local build uses only rootless Podman, and records native repository digests without manufacturing them", async () => {
  const calls = [];
  const id = "a".repeat(64),
    manifest = "b".repeat(64);
  const input = {
    installation: "11111111-1111-4111-8111-111111111111",
    source: "/owned/snapshot",
    archiveRoot: "/owned/archives",
    uid: 1234,
    imageInputs: {
      node: `node@sha256:${id}`,
      rust: `rust@sha256:${id}`,
      nginx: `nginx@sha256:${id}`,
    },
  };
  input.imageInputs.playwright = `playwright@sha256:${id}`;
  const deps = {
    uid: () => 1234,
    run: async (program, args) => {
      calls.push([program, args]);
      if (args[0] === "info")
        return JSON.stringify({
          host: { security: { rootless: true } },
          store: {
            graphRoot:
              "/var/lib/concord/runner-home/.local/share/containers/storage",
          },
        });
      if (args[0] === "image")
        return JSON.stringify([
          {
            Id: `sha256:${id}`,
            RepoDigests: [
              `localhost/concord-${input.installation}/command@sha256:${manifest}`,
            ],
            Config: {
              Labels: {
                "concord.supervisor": "command-supervisor-v1",
                "concord.attestation": "command-attestation-v2",
              },
              Volumes: null,
            },
          },
        ]);
      return "";
    },
    record: async () => {},
    space: async () => {},
    reserveArchive: async () => ({
      fd: 3,
      stat: async () => ({ dev: 1, ino: 2 }),
      sync: async () => {},
      close: async () => {},
    }),
    archive: async () => ({ sha256: id, bytes: 4096 }),
  };
  const result = await buildLocalImages(input, deps);
  assert.equal(
    result.command.reference,
    `localhost/concord-${input.installation}/command@sha256:${manifest}`,
  );
  assert.equal(calls.filter(([, args]) => args[0] === "build").length, 6);
  assert.ok(calls.every(([program]) => program === "/usr/bin/podman"));
  assert.ok(
    calls
      .filter(([, args]) => args[0] === "build")
      .every(([, args]) => args.includes("--pull=never")),
  );
  await assert.rejects(
    buildLocalImages(input, { ...deps, uid: () => 0 }),
    /builder_identity_invalid/,
  );
});
