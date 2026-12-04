import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLocalImages } from "./images.mjs";
import { runBuildTask } from "./build-task.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("rootless image build resumes only matching protected archives", async () => {
  const installation = "11111111-1111-4111-8111-111111111111";
  const id = "a".repeat(64);
  const targets = ["api", "worker", "runner", "web", "command", "browser"];
  const imageInputs = {
    node: `node@sha256:${id}`,
    rust: `rust@sha256:${id}`,
    nginx: `nginx@sha256:${id}`,
    playwright: `playwright@sha256:${id}`,
  };
  const resume = Object.fromEntries(
    targets.map((target) => [
      target,
      {
        name: `localhost/concord-${installation}/${target}`,
        id: `sha256:${id}`,
        archive: {
          path: `/archives/${target}.tar`,
          sha256: "b".repeat(64),
          bytes: 10,
        },
      },
    ]),
  );
  const calls = [];
  const result = await buildLocalImages(
    {
      installation,
      source: "/snapshot",
      archiveRoot: "/archives",
      uid: 1234,
      imageInputs,
      resume,
    },
    {
      uid: () => 1234,
      run: async (_program, args) => {
        calls.push(args);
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
                `localhost/concord-${installation}/command@sha256:${"c".repeat(64)}`,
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
      archive: async (path) => ({ sha256: "b".repeat(64), bytes: 10, path }),
      record: async () => {},
      space: async () => {},
    },
  );
  assert.equal(Object.keys(result).length, targets.length);
  assert.equal(calls.filter((args) => args[0] === "build").length, 0);
  await assert.rejects(
    buildLocalImages(
      {
        installation,
        source: "/snapshot",
        archiveRoot: "/archives",
        uid: 1234,
        imageInputs,
        resume: {
          ...resume,
          api: {
            ...resume.api,
            archive: { ...resume.api.archive, sha256: "d".repeat(64) },
          },
        },
      },
      {
        uid: () => 1234,
        run: async (_program, args) =>
          args[0] === "info"
            ? JSON.stringify({
                host: { security: { rootless: true } },
                store: {
                  graphRoot:
                    "/var/lib/concord/runner-home/.local/share/containers/storage",
                },
              })
            : args[0] === "image"
              ? JSON.stringify([
                  {
                    Id: `sha256:${id}`,
                    RepoDigests: [
                      `localhost/concord-${installation}/command@sha256:${"c".repeat(64)}`,
                    ],
                    Config: {
                      Labels: {
                        "concord.supervisor": "command-supervisor-v1",
                        "concord.attestation": "command-attestation-v2",
                      },
                      Volumes: null,
                    },
                  },
                ])
              : "",
        archive: async () => ({ sha256: "b".repeat(64), bytes: 10 }),
        record: async () => {},
        space: async () => {},
      },
    ),
    /image_archive_changed/,
  );
});

test("the production build task reloads its durable archive receipts after interruption", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-build-resume-"));
  const id = "a".repeat(64),
    installation = "11111111-1111-4111-8111-111111111111";
  const context = {
    installationId: installation,
    snapshotRoot: "/immutable/snapshot",
    archiveRoot: root,
    serviceUid: process.getuid(),
    imageInputs: Object.fromEntries(
      ["node", "nginx", "rust", "playwright"].map((name) => [
        name,
        `${name}@sha256:${id}`,
      ]),
    ),
  };
  let builds = 0;
  const dependencies = {
    run: async (_program, args) => {
      if (args[0] === "info")
        return JSON.stringify({
          host: { security: { rootless: true } },
          store: {
            graphRoot:
              "/var/lib/concord/runner-home/.local/share/containers/storage",
          },
        });
      if (args[0] === "build") builds++;
      if (args[0] === "image")
        return JSON.stringify([
          {
            Id: `sha256:${id}`,
            RepoDigests: [
              `localhost/concord-${installation}/command@sha256:${id}`,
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
    reserveArchive: async () => ({
      fd: 3,
      stat: async () => ({ dev: 1, ino: 2 }),
      sync: async () => {},
      close: async () => {},
    }),
    archive: async () => ({ sha256: id, bytes: 10 }),
    space: async () => {},
  };
  try {
    await runBuildTask(context, dependencies);
    assert.equal(builds, 6);
    await runBuildTask(context, dependencies);
    assert.equal(builds, 6);
    await assert.rejects(
      runBuildTask(
        { ...context, snapshotRoot: "/different/snapshot" },
        dependencies,
      ),
      /build_journal_binding_changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
