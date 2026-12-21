import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  writeFile,
  mkdir,
  symlink,
  readFile,
  readlink,
  stat,
  rm,
  readdir,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  commandSourcePreparationSchema,
  digestCommandSourceDescriptor,
} from "@werkli/contracts";
import { createCommandSources } from "./command-sources.js";
import { acquireCommandLock } from "./command-source-lock.js";

const exec = promisify(execFile);
test("unavailable application code never becomes an empty published repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-unavailable-")),
    id = crypto.randomUUID();
  const descriptor = {
    version: "command-source-descriptor-v1",
    workspaceId: id,
    analysisSessionId: id,
    attemptId: id,
    commandRequestId: id,
    executionId: id,
    executionOperationId: id,
    sources: ["context", "code"].map((kind) => ({
      kind,
      availability: "unavailable",
      connectionId: null,
      sourceGeneration: null,
      snapshotId: null,
      revision: null,
    })),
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
  const sources = await createCommandSources(root);
  try {
    await expect(sources.prepare(request)).rejects.toMatchObject({
      reason: "source_unavailable",
      retryable: false,
    });
    expect(await readdir(join(root, "bases"))).toEqual([]);
    expect(await readdir(join(root, "mirrors"))).toEqual([]);
  } finally {
    sources.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["sha1", "sha256"])(
  "materializes exact %s history, executable bits and symlinks without remote or private mirror dependencies",
  async (format) => {
    const root = await mkdtemp(join(tmpdir(), "command-sources-"));
    const repository = join(root, "fixture"),
      id = crypto.randomUUID();
    await mkdir(repository);
    const git = (...args: string[]) => exec("git", args, { cwd: repository });
    try {
      await git("init", "--initial-branch=main", `--object-format=${format}`);
      await git("config", "user.name", "Fixture");
      await git("config", "user.email", "fixture@example.test");
      await writeFile(
        join(repository, "script"),
        "#!/bin/sh\nprintf exact\\n\n",
        { mode: 0o755 },
      );
      await writeFile(
        join(repository, ".gitattributes"),
        "script text eol=crlf filter=hostile\n",
      );
      await symlink("/etc/passwd", join(repository, "external"));
      await git("add", ".");
      await git("commit", "-m", "original");
      const original = (await git("rev-parse", "HEAD")).stdout.trim();
      const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"f".repeat(64)}\nsize 1000000000\n`;
      await writeFile(join(repository, "lfs-pointer"), pointer);
      await writeFile(
        join(repository, ".gitmodules"),
        '[submodule "module"]\n\tpath = vendor/module\n\turl = https://must-not-fetch.invalid/module\n',
      );
      await git(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${original},vendor/module`,
      );
      await writeFile(join(repository, "history"), "reachable\n");
      await git("add", "history", "lfs-pointer", ".gitmodules");
      await git("commit", "-m", "pinned");
      const revision = (await git("rev-parse", "HEAD")).stdout.trim();
      await writeFile(join(repository, "script"), "changed\n");
      await git("commit", "-am", "moved");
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
            url: "https://git.example.test/app.git",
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
        credentials: [
          {
            kind: "code",
            connectionId: id,
            credential: { token: "materializer-canary" },
          },
        ],
      });
      const marker = join(root, "ambient-helper-ran"),
        helper = join(root, "ambient-helper"),
        configuration = join(root, "ambient-config");
      await writeFile(helper, `#!/bin/sh\ntouch '${marker}'\n`, {
        mode: 0o755,
      });
      await writeFile(
        configuration,
        `[core]\n\tfsmonitor = ${helper}\n[filter "hostile"]\n\tsmudge = ${helper}\n`,
      );
      vi.stubEnv("GIT_CONFIG_GLOBAL", configuration);
      const sources = await createCommandSources(join(root, "private"), {
        localRepository: () => repository,
        limits: {
          freeBytes: 0,
          mirrorBytes: 1024 ** 2,
          targetBytes: 2 * 1024 ** 2,
          totalBytes: 16 * 1024 ** 2,
        },
      });
      const prepared = await sources.prepare(request);
      vi.unstubAllEnvs();
      await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
      const code = prepared.sources.find((source) => source.kind === "code")!;
      expect(await readFile(join(code.path, "script"), "utf8")).toBe(
        "#!/bin/sh\nprintf exact\\n\n",
      );
      expect((await stat(join(code.path, "script"))).mode & 0o777).toBe(0o555);
      expect(await readlink(join(code.path, "external"))).toBe("/etc/passwd");
      expect(await readFile(join(code.path, "lfs-pointer"), "utf8")).toBe(
        pointer,
      );
      expect(await readdir(join(code.path, "vendor", "module"))).toEqual([]);
      expect(
        (
          await exec("git", ["rev-parse", "HEAD"], { cwd: code.path })
        ).stdout.trim(),
      ).toBe(revision);
      expect((await exec("git", ["remote"], { cwd: code.path })).stdout).toBe(
        "",
      );
      expect(
        (
          await exec("git", ["rev-list", "--count", "HEAD"], { cwd: code.path })
        ).stdout.trim(),
      ).toBe("2");
      await rm(join(root, "private", "mirrors"), {
        recursive: true,
        force: true,
      });
      const journal = new DatabaseSync(
        join(root, "private", "state", "sources.sqlite"),
      );
      journal
        .prepare("UPDATE targets SET manifest = NULL WHERE id = ?")
        .run(id);
      journal.close();
      const manifest = join(root, "private", "bases", id, "manifest.json");
      const { version, ...rest } = prepared;
      await writeFile(manifest, JSON.stringify({ ...rest, version }));
      expect(await sources.recover(request.descriptor)).toEqual(prepared);
      await writeFile(
        manifest,
        JSON.stringify({ ...prepared, descriptorDigest: "invalid" }),
      );
      await expect(sources.recover(request.descriptor)).rejects.toMatchObject({
        reason: "source_unsafe",
      });
      expect(
        await readFile(join(code.path, ".git", "config"), "utf8"),
      ).not.toMatch(/materializer-canary|fixture|private/);
      expect(await sources.cleanup(id, false)).toBe("pending");
      await sources.fence(id);
      expect(await sources.cleanup(id, true)).toBe("completed");
      expect(await sources.recover(request.descriptor)).toBeNull();
      sources.close();
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("mirror lock remains held by an inherited Git descriptor after its owner closes", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-lock-"));
  const lock = await acquireCommandLock(root, "mirror", 0);
  const child = spawn("git", ["hash-object", "--stdin"], {
    stdio: ["pipe", "ignore", "ignore", lock.fd],
  });
  const exited = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  try {
    await lock.close();
    await expect(acquireCommandLock(root, "mirror", 0)).rejects.toThrow(
      "source_lock_unavailable",
    );
    child.stdin!.end("object");
    await exited;
    const next = await acquireCommandLock(root, "mirror", 0);
    await next.close();
  } finally {
    child.stdin!.end();
    await exited;
    await rm(root, { recursive: true, force: true });
  }
});

test("a malformed Git tree cannot traverse a previously materialized symlink", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-tree-containment-")),
    repository = join(root, "repository"),
    outside = join(root, "outside");
  await mkdir(repository);
  await mkdir(outside);
  await writeFile(join(outside, "protected"), "unchanged");
  await exec("git", ["init", "--bare"], { cwd: repository });
  const object = async (type: string, content: Buffer) => {
    const child = spawn(
      "git",
      ["hash-object", "-w", "-t", type, "--stdin", "--literally"],
      { cwd: repository },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    const done = new Promise<void>((resolve, reject) =>
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error("fixture failed")),
      ),
    );
    child.stdin.end(content);
    await done;
    return output.trim();
  };
  const target = await object("blob", Buffer.from(outside)),
    content = await object("blob", Buffer.from("must not escape"));
  const subtree = await object(
    "tree",
    Buffer.concat([Buffer.from("100644 added\0"), Buffer.from(content, "hex")]),
  );
  const tree = await object(
    "tree",
    Buffer.concat([
      Buffer.from("120000 escape\0"),
      Buffer.from(target, "hex"),
      Buffer.from("40000 escape\0"),
      Buffer.from(subtree, "hex"),
    ]),
  );
  const revision = await object(
    "commit",
    Buffer.from(
      `tree ${tree}\nauthor Fixture <fixture@example.test> 1 +0000\ncommitter Fixture <fixture@example.test> 1 +0000\n\nMalformed fixture\n`,
    ),
  );
  const id = crypto.randomUUID();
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
  const sources = await createCommandSources(join(root, "private"), {
    localRepository: () => repository,
    limits: {
      freeBytes: 0,
      mirrorBytes: 1024 ** 2,
      targetBytes: 2 * 1024 ** 2,
      totalBytes: 16 * 1024 ** 2,
    },
  });
  try {
    await expect(sources.prepare(request)).rejects.toBeInstanceOf(Error);
    expect(await readdir(outside)).toEqual(["protected"]);
    expect(await readFile(join(outside, "protected"), "utf8")).toBe(
      "unchanged",
    );
  } finally {
    sources.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("HTTP preparation scopes credentials, rejects redirects and unapproved plaintext, and fences publication in flight", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-http-")),
    repository = join(root, "app.git");
  await mkdir(repository);
  const git = (...args: string[]) => exec("git", args, { cwd: repository });
  await git("init", "--bare");
  const work = join(root, "work");
  await exec("git", ["clone", repository, work]);
  await exec("git", ["config", "user.name", "Fixture"], { cwd: work });
  await exec("git", ["config", "user.email", "fixture@example.test"], {
    cwd: work,
  });
  await writeFile(join(work, "file"), "exact HTTP content\n");
  await exec("git", ["add", "file"], { cwd: work });
  await exec("git", ["commit", "-m", "HTTP fixture"], { cwd: work });
  await exec("git", ["push", "origin", "HEAD"], { cwd: work });
  await git("update-server-info");
  const revision = (
    await exec("git", ["rev-parse", "HEAD"], { cwd: work })
  ).stdout.trim();
  let redirect = false,
    alternate = false,
    sameOriginAlternate = false,
    alternateRequests = 0,
    otherRequests = 0,
    otherRepositoryRequests = 0;
  let pauseObjects = false,
    announceFetch = () => {},
    releaseFetch = () => {};
  let resumeFetch = Promise.resolve();
  const authorization: (string | undefined)[] = [];
  const other = createServer((_request, response) => {
    otherRequests++;
    response.end("not a repository");
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const server = createServer((request, response) => {
    authorization.push(request.headers.authorization);
    if (request.url?.startsWith("/other.git/")) otherRepositoryRequests++;
    if (redirect) {
      response.writeHead(302, {
        location: `http://127.0.0.1:${(other.address() as { port: number }).port}/stolen`,
      });
      response.end();
      return;
    }
    if (request.headers.authorization !== "Bearer HTTP-CREDENTIAL-CANARY") {
      response.writeHead(401);
      response.end();
      return;
    }
    const path = new URL(request.url!, "http://fixture").pathname;
    if (!path.startsWith("/app.git/") || path.includes("..")) {
      response.writeHead(404);
      response.end();
      return;
    }
    if (alternate && path.startsWith("/app.git/objects/")) {
      if (
        path.endsWith("/info/http-alternates") ||
        path.endsWith("/info/alternates")
      ) {
        alternateRequests++;
        response.end(
          sameOriginAlternate
            ? `${origin}/other.git/objects\n`
            : `http://127.0.0.1:${(other.address() as { port: number }).port}/alternate/objects\n`,
        );
      } else {
        response.writeHead(404);
        response.end();
      }
      return;
    }
    void (async () => {
      if (pauseObjects && path.includes("/objects/")) {
        announceFetch();
        await resumeFetch;
      }
      return readFile(join(root, path.slice(1)));
    })()
      .then((content) => {
        response.setHeader("content-type", "application/octet-stream");
        response.end(content);
      })
      .catch(() => {
        response.writeHead(404);
        response.end();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const makeRequest = async () => {
    const id = crypto.randomUUID();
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
          url: `${origin}/app.git`,
        },
      ],
    };
    return commandSourcePreparationSchema.parse({
      version: "command-source-preparation-v1",
      requestOperationId: crypto.randomUUID(),
      executionOperationId: id,
      policyDecisionId: id,
      commandDigest: "a".repeat(64),
      executionBodyDigest: "b".repeat(64),
      descriptor,
      descriptorDigest: await digestCommandSourceDescriptor(descriptor),
      credentials: [
        {
          kind: "code",
          connectionId: id,
          credential: { token: "HTTP-CREDENTIAL-CANARY" },
        },
      ],
    });
  };
  const limits = {
    freeBytes: 0,
    mirrorBytes: 1024 ** 2,
    targetBytes: 2 * 1024 ** 2,
    totalBytes: 16 * 1024 ** 2,
    lockMs: 50,
  };
  const denied = await createCommandSources(join(root, "denied"), { limits });
  const sources = await createCommandSources(join(root, "private"), {
    trustedHttpOrigins: [origin],
    limits,
  });
  await exec(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-days",
      "1",
      "-keyout",
      join(root, "tls-key.pem"),
      "-out",
      join(root, "tls-cert.pem"),
    ],
    { timeout: 30_000 },
  );
  const tlsAuthorization: (string | undefined)[] = [];
  const tls = createHttpsServer(
    {
      key: await readFile(join(root, "tls-key.pem")),
      cert: await readFile(join(root, "tls-cert.pem")),
    },
    (request, response) => {
      tlsAuthorization.push(request.headers.authorization);
      response.writeHead(302, {
        location: `http://127.0.0.1:${(other.address() as { port: number }).port}/downgrade`,
      });
      response.end();
    },
  );
  await new Promise<void>((resolve) => tls.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("RUNNER_REPOSITORY_CA_FILE", join(root, "tls-cert.pem"));
  const encrypted = await createCommandSources(join(root, "encrypted"), {
    limits,
  }).finally(() => vi.unstubAllEnvs());
  try {
    await expect(denied.prepare(await makeRequest())).rejects.toMatchObject({
      reason: "source_unsafe",
    });
    expect(authorization).toHaveLength(0);
    redirect = true;
    await expect(sources.prepare(await makeRequest())).rejects.toBeInstanceOf(
      Error,
    );
    expect(otherRequests).toBe(0);
    alternate = true;
    redirect = false;
    await expect(sources.prepare(await makeRequest())).rejects.toBeInstanceOf(
      Error,
    );
    expect(alternateRequests).toBeGreaterThan(0);
    expect(otherRequests).toBe(0);
    sameOriginAlternate = true;
    await expect(sources.prepare(await makeRequest())).rejects.toBeInstanceOf(
      Error,
    );
    expect(otherRepositoryRequests).toBe(0);
    alternate = false;
    const downgrade = await makeRequest();
    downgrade.descriptor.sources[1]!.url = `https://127.0.0.1:${(tls.address() as { port: number }).port}/app.git`;
    downgrade.descriptorDigest = await digestCommandSourceDescriptor(
      downgrade.descriptor,
    );
    await expect(encrypted.prepare(downgrade)).rejects.toBeInstanceOf(Error);
    expect(tlsAuthorization.length).toBeGreaterThan(0);
    expect(
      tlsAuthorization.every(
        (header) => header === "Bearer HTTP-CREDENTIAL-CANARY",
      ),
    ).toBe(true);
    expect(otherRequests).toBe(0);
    redirect = false;
    const request = await makeRequest(),
      prepared = await sources.prepare(request);
    expect(
      await readFile(join(prepared.sources[0]!.path, "file"), "utf8"),
    ).toBe("exact HTTP content\n");
    expect(
      authorization.every(
        (header) => header === "Bearer HTTP-CREDENTIAL-CANARY",
      ),
    ).toBe(true);
    await sources.fence(request.executionOperationId);
    await sources.cleanup(request.executionOperationId, true);
    const interrupted = await makeRequest();
    const fetching = new Promise<void>((resolve) => {
      announceFetch = resolve;
    });
    resumeFetch = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    pauseObjects = true;
    const pending = sources.prepare(interrupted);
    await fetching;
    await expect(sources.prepare(interrupted)).rejects.toMatchObject({
      reason: "source_capacity_exhausted",
      retryable: true,
    });
    expect(
      (
        await stat(
          join(root, "private", "staging", interrupted.executionOperationId),
        )
      ).isDirectory(),
    ).toBe(true);
    await sources.fence(interrupted.executionOperationId);
    releaseFetch();
    await expect(pending).rejects.toMatchObject({
      reason: "source_verification_denied",
    });
    expect(await sources.recover(interrupted.descriptor)).toBeNull();
    expect(await readdir(join(root, "private", "staging"))).toEqual([]);
  } finally {
    releaseFetch();
    denied.close();
    sources.close();
    encrypted.close();
    server.closeAllConnections();
    other.closeAllConnections();
    tls.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => server.close(() => resolve())),
      new Promise<void>((resolve) => other.close(() => resolve())),
      new Promise<void>((resolve) => tls.close(() => resolve())),
    ]);
    await rm(root, { recursive: true, force: true });
  }
});
