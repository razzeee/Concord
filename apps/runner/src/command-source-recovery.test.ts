import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test, vi } from "vitest";
import {
  commandSourcePreparationSchema,
  digestCommandSourceDescriptor,
} from "@concord/contracts";
import { createCommandSources } from "./command-sources.js";
import { acquireCommandLock } from "./command-source-lock.js";
import { CommandSourceDeadline } from "./command-source-deadline.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});
afterEach(async () => {
  vi.mocked(open).mockImplementation(
    (
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      )
    ).open,
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "source-recovery-")),
    repository = join(root, "repository"),
    privateRoot = join(root, "private"),
    id = crypto.randomUUID();
  await mkdir(repository);
  const git = (...args: string[]) =>
    promisify(execFile)("git", args, { cwd: repository });
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "Fixture");
  await git("config", "user.email", "fixture@example.test");
  await writeFile(join(repository, "file"), "pinned content\n");
  await git("add", "file");
  await git("commit", "-m", "fixture");
  const revision = (await git("rev-parse", "HEAD")).stdout.trim();
  const descriptor = {
    version: "command-source-descriptor-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    executionId: id,
    executionOperationId: id,
    sources: [
      {
        kind: "context",
        availability: "unavailable",
        connectionId: null,
        sourceGeneration: null,
        snapshotId: null,
        revision: null,
      },
      {
        kind: "code",
        availability: "available",
        connectionId: id,
        sourceGeneration: 1,
        snapshotId: id,
        revision,
        url: "https://git.example.test/app",
      },
    ],
  };
  const request = commandSourcePreparationSchema.parse({
    version: "command-source-preparation-v1",
    requestOperationId: crypto.randomUUID(),
    executionOperationId: id,
    policyDecisionId: id,
    commandDigest: "a".repeat(64),
    executionBodyDigest: "b".repeat(64),
    descriptor,
    descriptorDigest: await digestCommandSourceDescriptor(descriptor),
    credentials: [],
  });
  const options = {
    localRepository: () => repository,
    limits: {
      freeBytes: 0,
      mirrorBytes: 1024 ** 2,
      targetBytes: 2 * 1024 ** 2,
      totalBytes: 16 * 1024 ** 2,
    },
  };
  const sources = await createCommandSources(privateRoot, options);
  const journal = new DatabaseSync(
    join(privateRoot, "state", "sources.sqlite"),
  );
  return {
    root,
    privateRoot,
    request,
    sources,
    options,
    journal,
    close: async () => {
      await sources.fence(id);
      await sources.cleanup(id, true);
      journal.close();
      sources.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("cleanup cannot commit completed until both surviving parent directories are flushed", async () => {
  const f = await fixture();
  await f.sources.prepare(f.request);
  await f.sources.fence(f.request.executionOperationId);
  const actual =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  const flushed: string[] = [];
  let fail = true;
  vi.mocked(open).mockImplementation(async (path, ...args) => {
    const handle = await actual.open(path, ...args);
    if (
      [join(f.privateRoot, "staging"), join(f.privateRoot, "bases")].includes(
        String(path),
      )
    ) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        flushed.push(String(path));
        if (fail && path === join(f.privateRoot, "bases"))
          throw new Error("injected parent flush failure");
        await sync();
      };
    }
    return handle;
  });
  try {
    expect(await f.sources.cleanup(f.request.executionOperationId, true)).toBe(
      "failed",
    );
    expect(
      f.journal
        .prepare("SELECT cleanup FROM targets WHERE id = ?")
        .get(f.request.executionOperationId),
    ).toMatchObject({ cleanup: "failed" });
    fail = false;
    expect(await f.sources.cleanup(f.request.executionOperationId, true)).toBe(
      "completed",
    );
    expect(flushed).toEqual([
      join(f.privateRoot, "staging"),
      join(f.privateRoot, "bases"),
      join(f.privateRoot, "staging"),
      join(f.privateRoot, "bases"),
    ]);
  } finally {
    fail = false;
    await f.close();
  }
});

test.each([false, true])(
  "abandoned slot 1 capacity is reclaimed only after its inherited writer lock releases, live=%s",
  async (live) => {
    const f = await fixture();
    let child: ReturnType<typeof spawn> | undefined,
      exited = Promise.resolve();
    if (live) {
      const owner = await acquireCommandLock(f.privateRoot, "slot:1", 0);
      child = spawn("git", ["hash-object", "--stdin"], {
        stdio: ["pipe", "ignore", "ignore", owner.fd],
      });
      exited = new Promise<void>((resolve) =>
        child!.once("close", () => resolve()),
      );
      await owner.close();
    }
    f.journal
      .prepare("INSERT INTO reservations(slot, bytes) VALUES (1, ?)")
      .run(16 * 1024 ** 2);
    try {
      if (live) {
        await expect(f.sources.prepare(f.request)).rejects.toMatchObject({
          reason: "source_capacity_exhausted",
        });
        expect(
          f.journal
            .prepare("SELECT slot FROM reservations WHERE slot = 1")
            .get(),
        ).toBeDefined();
        child!.stdin!.end("object");
        await exited;
      }
      expect(
        await f.sources.prepare({
          ...f.request,
          requestOperationId: crypto.randomUUID(),
        }),
      ).toMatchObject({ executionOperationId: f.request.executionOperationId });
      expect(f.journal.prepare("SELECT slot FROM reservations").all()).toEqual(
        [],
      );
    } finally {
      child?.stdin?.end();
      await exited;
      await f.close();
    }
  },
);

test.each(["lock", "recovery", "second-recovery", "publication"])(
  "one preparation deadline includes %s rather than restarting after it",
  async (phase) => {
    const f = await fixture(),
      controller = new AbortController(),
      deadline = new CommandSourceDeadline(240_000, controller.signal);
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    let entered = () => {};
    const blocked = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held =
      phase === "lock"
        ? await acquireCommandLock(
            f.privateRoot,
            `execution:${f.request.executionOperationId}`,
          )
        : undefined;
    if (phase === "recovery" || phase === "second-recovery")
      await f.sources.prepare(f.request);
    let manifests = 0;
    vi.mocked(open).mockImplementation(async (path, ...args) => {
      if (
        phase === "second-recovery" &&
        path ===
          join(
            f.privateRoot,
            "bases",
            f.request.executionOperationId,
            "manifest.json",
          )
      ) {
        manifests++;
        if (manifests === 1)
          throw Object.assign(new Error("publication not yet visible"), {
            code: "ENOENT",
          });
        controller.abort();
        entered();
      }
      const handle = await actual.open(path, ...args);
      if (
        phase === "lock" &&
        String(path).startsWith(join(f.privateRoot, "locks"))
      )
        entered();
      if (
        phase === "recovery" &&
        path ===
          join(
            f.privateRoot,
            "bases",
            f.request.executionOperationId,
            "code",
            ".git",
            "config",
          )
      ) {
        controller.abort();
        entered();
      }
      return handle;
    });
    const pending = f.sources.prepare(
      f.request,
      async () => {
        if (phase === "publication") {
          controller.abort();
          entered();
        }
      },
      deadline,
    );
    try {
      await Promise.all([
        expect(pending).rejects.toMatchObject({
          reason: "source_deadline_exceeded",
          retryable: true,
        }),
        blocked.then(async () => {
          controller.abort();
          await held?.close();
        }),
      ]);
      if (phase === "second-recovery") expect(manifests).toBe(2);
    } finally {
      await pending.catch(() => {});
      await f.close();
    }
  },
);
