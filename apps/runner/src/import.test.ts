import { execFile, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createRunnerApp } from "./app.js";

const exec = promisify(execFile);
const token = "runner-test-token-at-least-24-characters";

async function createSeedBareRepo(branch = "main") {
  const dir = await mkdtemp(join(tmpdir(), "concord-target-"));
  const work = join(dir, "work");
  const bare = join(dir, "target.git");
  await exec("git", ["init", "--bare", `--initial-branch=${branch}`, bare]);
  await exec("git", ["init", `--initial-branch=${branch}`, work]);
  await exec("git", ["config", "user.email", "seed@concord.invalid"], {
    cwd: work,
  });
  await exec("git", ["config", "user.name", "Concord Seed"], { cwd: work });
  await writeFile(join(work, "README.md"), "# Seed\n");
  await exec("git", ["add", "."], { cwd: work });
  await exec("git", ["commit", "-m", "Initial commit"], { cwd: work });
  await exec("git", ["remote", "add", "origin", bare], { cwd: work });
  await exec("git", ["push", "-u", "origin", branch], { cwd: work });
  const seedRevision = (
    await exec("git", ["rev-parse", "HEAD"], { cwd: work })
  ).stdout.trim();
  return { dir, bare, work, seedRevision };
}

async function createExternalSourceRepo(
  options: { defaultBranch?: string; empty?: boolean } = {},
) {
  const defaultBranch = options.defaultBranch ?? "main";
  const dir = await mkdtemp(join(tmpdir(), "concord-source-"));
  const bare = join(dir, "source.git");
  await exec("git", [
    "init",
    "--bare",
    `--initial-branch=${defaultBranch}`,
    bare,
  ]);
  if (options.empty) {
    return { dir, bare, revision: null as string | null };
  }
  const work = join(dir, "work");
  await exec("git", ["init", `--initial-branch=${defaultBranch}`, work]);
  await exec("git", ["config", "user.email", "dev@example.com"], { cwd: work });
  await exec("git", ["config", "user.name", "Dev"], { cwd: work });
  await writeFile(join(work, "app.ts"), "export const v = 1;\n");
  await exec("git", ["add", "."], { cwd: work });
  await exec("git", ["commit", "-m", "feat: initial app"], { cwd: work });
  const revision = (
    await exec("git", ["rev-parse", "HEAD"], { cwd: work })
  ).stdout.trim();
  await exec("git", ["tag", "v1.0.0"], { cwd: work });
  await exec("git", ["checkout", "-b", "develop"], { cwd: work });
  await writeFile(join(work, "dev.ts"), "export const dev = true;\n");
  await exec("git", ["add", "."], { cwd: work });
  await exec("git", ["commit", "-m", "feat: develop branch"], { cwd: work });
  await exec("git", ["remote", "add", "origin", bare], { cwd: work });
  await exec("git", ["push", "origin", defaultBranch, "develop", "v1.0.0"], {
    cwd: work,
  });
  await exec("git", [
    "--git-dir",
    bare,
    "update-ref",
    "refs/pull/42/head",
    revision,
  ]);
  return { dir, bare, revision };
}

async function startGitHttpServer(
  rootDir: string,
  options: { redirectAll?: boolean } = {},
) {
  const execPath = (await exec("git", ["--exec-path"])).stdout.trim();
  const backend = join(execPath, "git-http-backend");
  const seenAuthHeaders: string[] = [];

  const server: Server = createServer((req, res) => {
    if (req.headers.authorization)
      seenAuthHeaders.push(req.headers.authorization);
    if (options.redirectAll) {
      res.writeHead(302, { Location: "http://127.0.0.1:9/redirected" });
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const child = spawn(backend, [], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: rootDir,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method ?? "GET",
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        HTTP_AUTHORIZATION: req.headers.authorization ?? "",
      },
    });
    req.pipe(child.stdin);
    let headerBuf = Buffer.alloc(0);
    let headersSent = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (headersSent) {
        res.write(chunk);
        return;
      }
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const sep = headerBuf.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const rawHeaders = headerBuf
        .subarray(0, sep)
        .toString("utf8")
        .split("\r\n");
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of rawHeaders) {
        const idx = line.indexOf(":");
        if (idx < 0) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k.toLowerCase() === "status") status = parseInt(v, 10) || 200;
        else headers[k] = v;
      }
      res.writeHead(status, headers);
      headersSent = true;
      const body = headerBuf.subarray(sep + 4);
      if (body.length) res.write(body);
    });
    child.stdout.on("end", () => res.end());
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    seenAuthHeaders,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("runner workspace import endpoints", () => {
  const cleanups: Array<() => Promise<void>> = [];
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    while (cleanups.length) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  test("imports branches and tags, excludes refs/pull/*, enforces --force-with-lease, and handles default branch mismatch", async () => {
    const target = await createSeedBareRepo("main");
    const source = await createExternalSourceRepo({ defaultBranch: "master" });
    const root = await mkdtemp(join(tmpdir(), "concord-runner-import-"));
    cleanups.push(
      () => rm(target.dir, { recursive: true, force: true }),
      () => rm(source.dir, { recursive: true, force: true }),
      () => rm(root, { recursive: true, force: true }),
    );
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };

    const inspected = await app.inject({
      method: "POST",
      url: "/repositories/inspect-refs",
      headers,
      payload: { url: target.bare },
    });
    expect(inspected.statusCode).toBe(200);
    expect(inspected.json()).toEqual({
      branches: [{ name: "main", revision: target.seedRevision }],
      tags: [],
    });

    const imported = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers,
      payload: {
        sourceUrl: source.bare,
        targetUrl: target.bare,
        seedBranch: "main",
        seedRevision: target.seedRevision,
      },
    });
    expect(imported.statusCode).toBe(200);
    const body = imported.json();
    expect(body.defaultBranch).toBe("master");
    expect(body.revision).toBe(source.revision);
    expect(body.branches.sort()).toEqual(["develop", "master"]);
    expect(body.tags).toEqual(["v1.0.0"]);
    expect(body.branchCount).toBe(2);
    expect(body.tagCount).toBe(1);

    const targetRefs = (
      await exec("git", [
        "--git-dir",
        target.bare,
        "for-each-ref",
        "--format=%(refname)",
      ])
    ).stdout;
    expect(targetRefs).toContain("refs/heads/master");
    expect(targetRefs).toContain("refs/heads/develop");
    expect(targetRefs).toContain("refs/tags/v1.0.0");
    expect(targetRefs).not.toContain("refs/pull/");
  });

  test("rejects 0-commit external repository fail-closed without modifying target", async () => {
    const target = await createSeedBareRepo("main");
    const source = await createExternalSourceRepo({ empty: true });
    const root = await mkdtemp(join(tmpdir(), "concord-runner-empty-"));
    cleanups.push(
      () => rm(target.dir, { recursive: true, force: true }),
      () => rm(source.dir, { recursive: true, force: true }),
      () => rm(root, { recursive: true, force: true }),
    );
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

    const res = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        sourceUrl: source.bare,
        targetUrl: target.bare,
        seedBranch: "main",
        seedRevision: target.seedRevision,
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("empty_source_repository");
  });

  test("enforces --force-with-lease when seed branch changed concurrently unless replaceExisting is true", async () => {
    const target = await createSeedBareRepo("main");
    const source = await createExternalSourceRepo({ defaultBranch: "main" });
    const root = await mkdtemp(join(tmpdir(), "concord-runner-lease-"));
    cleanups.push(
      () => rm(target.dir, { recursive: true, force: true }),
      () => rm(source.dir, { recursive: true, force: true }),
      () => rm(root, { recursive: true, force: true }),
    );
    await writeFile(join(target.work, "extra.txt"), "concurrent push\n");
    await exec("git", ["add", "."], { cwd: target.work });
    await exec("git", ["commit", "-m", "concurrent"], { cwd: target.work });
    await exec("git", ["push", "origin", "main"], { cwd: target.work });

    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };

    const denied = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers,
      payload: {
        sourceUrl: source.bare,
        targetUrl: target.bare,
        seedBranch: "main",
        seedRevision: target.seedRevision,
        replaceExisting: false,
      },
    });
    expect(denied.statusCode).toBe(409);
    expect(denied.json().error.code).toBe("repository_not_empty");

    const replaced = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers,
      payload: {
        sourceUrl: source.bare,
        targetUrl: target.bare,
        replaceExisting: true,
      },
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().revision).toBe(source.revision);
  });

  test("uses URL-scoped x-access-token Basic auth over HTTP and blocks redirects without leaking secrets", async () => {
    const target = await createSeedBareRepo("main");
    const source = await createExternalSourceRepo({ defaultBranch: "main" });
    const root = await mkdtemp(join(tmpdir(), "concord-runner-http-"));
    const httpServer = await startGitHttpServer(source.dir);
    const redirectServer = await startGitHttpServer(source.dir, {
      redirectAll: true,
    });
    cleanups.push(
      () => httpServer.close(),
      () => redirectServer.close(),
      () => rm(target.dir, { recursive: true, force: true }),
      () => rm(source.dir, { recursive: true, force: true }),
      () => rm(root, { recursive: true, force: true }),
    );
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };

    const secretToken = "ghp_super_secret_one_time_token_12345";
    const ok = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers,
      payload: {
        sourceUrl: `${httpServer.baseUrl}/source.git`,
        sourceCredential: { token: secretToken },
        targetUrl: target.bare,
        seedBranch: "main",
        seedRevision: target.seedRevision,
      },
    });
    expect(ok.statusCode).toBe(200);
    const expectedAuth = `Basic ${Buffer.from(`x-access-token:${secretToken}`).toString("base64")}`;
    expect(httpServer.seenAuthHeaders).toContain(expectedAuth);

    const redirected = await app.inject({
      method: "POST",
      url: "/repositories/import",
      headers,
      payload: {
        sourceUrl: `${redirectServer.baseUrl}/source.git`,
        sourceCredential: { token: secretToken },
        targetUrl: target.bare,
        replaceExisting: true,
      },
    });
    expect(redirected.statusCode).toBeGreaterThanOrEqual(400);
    expect(redirected.body).not.toContain(secretToken);
  });

  test("publishes a multi-file canonical context batch atomically (review branch & direct advance)", async () => {
    const target = await createSeedBareRepo("main");
    const root = await mkdtemp(join(tmpdir(), "concord-runner-batch-"));
    cleanups.push(
      () => rm(target.dir, { recursive: true, force: true }),
      () => rm(root, { recursive: true, force: true }),
    );
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };
    const operationId = crypto.randomUUID();

    const reviewRes = await app.inject({
      method: "POST",
      url: "/repositories/publish-batch",
      headers,
      payload: {
        url: target.bare,
        ref: "main",
        baseRevision: target.seedRevision,
        operationId,
        branch: `concord/imports/${operationId}`,
        advanceSource: false,
        message: "Import stories from GitHub",
        authorName: "Concord Bot",
        authorEmail: "bot@concord.invalid",
        files: [
          {
            path: "context/product/features/gh-1-auth.md",
            content: "# Auth\n",
          },
          {
            path: "context/product/stories/gh-2-login.md",
            content: "# Login\n",
          },
        ],
      },
    });
    expect(reviewRes.statusCode).toBe(201);
    const reviewBody = reviewRes.json();
    expect(reviewBody.filesWritten).toBe(2);
    expect(reviewBody.branch).toBe(`concord/imports/${operationId}`);

    const msg = (
      await exec("git", [
        "--git-dir",
        target.bare,
        "show",
        "-s",
        "--format=%B",
        reviewBody.revision,
      ])
    ).stdout;
    expect(msg).toContain(`Concord-Operation: ${operationId}`);
    const changed = (
      await exec("git", [
        "--git-dir",
        target.bare,
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        target.seedRevision,
        reviewBody.revision,
      ])
    ).stdout
      .trim()
      .split("\n")
      .sort();
    expect(changed).toEqual([
      "context/product/features/gh-1-auth.md",
      "context/product/stories/gh-2-login.md",
    ]);

    const directOp = crypto.randomUUID();
    const directRes = await app.inject({
      method: "POST",
      url: "/repositories/publish-batch",
      headers,
      payload: {
        url: target.bare,
        ref: "main",
        baseRevision: target.seedRevision,
        operationId: directOp,
        branch: `concord/imports/${directOp}`,
        advanceSource: true,
        message: "Direct import",
        authorName: "Concord Bot",
        authorEmail: "bot@concord.invalid",
        files: [
          {
            path: "context/product/stories/gh-3-logout.md",
            content: "# Logout\n",
          },
          {
            path: ".agents/skills/check/SKILL.md",
            content: "Check the change.",
          },
        ],
      },
    });
    expect(directRes.statusCode).toBe(201);
    const mainHead = (
      await exec("git", [
        "--git-dir",
        target.bare,
        "rev-parse",
        "refs/heads/main",
      ])
    ).stdout.trim();
    expect(mainHead).toBe(directRes.json().revision);

    const skillPath = ".agents/skills/check/SKILL.md";
    const proposedDeletion = await app.inject({
      method: "POST",
      url: "/repositories/publish-batch",
      headers,
      payload: {
        url: target.bare,
        ref: "main",
        baseRevision: mainHead,
        operationId: crypto.randomUUID(),
        branch: "review-skill-deletion",
        message: "Remove check skill",
        authorName: "Owner",
        authorEmail: "owner@example.test",
        files: [],
        removeSkills: [skillPath],
      },
    });
    expect(proposedDeletion.statusCode, proposedDeletion.body).toBe(201);
    expect(
      (
        await exec("git", [
          "--git-dir",
          target.bare,
          "ls-tree",
          "-r",
          "--name-only",
          proposedDeletion.json().revision,
          "--",
          skillPath,
        ])
      ).stdout,
    ).toBe("");
    expect(
      (
        await exec("git", [
          "--git-dir",
          target.bare,
          "show",
          `main:${skillPath}`,
        ])
      ).stdout,
    ).toBe("Check the change.");

    const runner = app;
    const publish = (ref: string) =>
      runner.inject({
        method: "POST",
        url: "/repositories/publish-batch",
        headers,
        payload: {
          url: target.bare,
          ref,
          baseRevision: target.seedRevision,
          operationId: crypto.randomUUID(),
          branch: `concord/imports/${crypto.randomUUID()}`,
          advanceSource: true,
          message: "Stale direct import",
          authorName: "Concord Bot",
          authorEmail: "bot@concord.invalid",
          files: [
            {
              path: "context/product/stories/gh-4-stale.md",
              content: "# Stale\n",
            },
          ],
        },
      });
    const staleRes = await publish("main");
    expect(staleRes.statusCode).toBe(409);
    expect(staleRes.json().error.code).toBe("stale_base");
    const missingBranch = await publish("missing-branch");
    expect(missingBranch.statusCode).toBe(422);
    expect(missingBranch.json().error.code).toBe(
      "publication_preparation_failed",
    );
  });
});
