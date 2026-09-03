import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createRunnerApp } from "./app.js";

const exec = promisify(execFile);
const token = "runner-test-token-at-least-24-characters";

async function fixtureRepository() {
  const directory = await mkdtemp(join(tmpdir(), "concord-git-fixture-"));
  await exec("git", ["init", "--initial-branch=main", directory]);
  await exec("git", ["config", "user.email", "fixture@example.com"], { cwd: directory });
  await exec("git", ["config", "user.name", "Fixture"], { cwd: directory });
  await writeFile(join(directory, "artifact.md"), "first\n");
  await mkdir(join(directory, "context", "product", "features"), { recursive: true });
  await writeFile(join(directory, "context", "product", "features", "checkout.md"), "pinned artifact\n");
  await exec("git", ["add", "."], { cwd: directory });
  await exec("git", ["commit", "-m", "first"], { cwd: directory });
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: directory });
  return { directory, revision: stdout.trim() };
}

describe("repository runner", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => app?.close());

  test("resolves a local repository and checks out the recorded revision after its branch advances", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(tmpdir(), "concord-runner-"));
    app = await createRunnerApp({ token, checkoutRoot: root, allowLocalRepositories: true, logger: false });

    const resolved = await app.inject({
      method: "POST",
      url: "/repositories/resolve",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: fixture.directory, ref: "main" },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toMatchObject({ revision: fixture.revision });

    await writeFile(join(fixture.directory, "artifact.md"), "second\n");
    await exec("git", ["commit", "-am", "second"], { cwd: fixture.directory });
    const checkedOut = await app.inject({
      method: "POST",
      url: "/repositories/checkout",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: fixture.directory, revision: fixture.revision },
    });
    expect(checkedOut.statusCode).toBe(201);
    const checkoutId = checkedOut.json<{ checkoutId: string; revision: string }>().checkoutId;
    expect(checkedOut.json()).toMatchObject({ revision: fixture.revision });
    expect(await readFile(join(root, "checkouts", checkoutId, "artifact.md"), "utf8")).toBe("first\n");
    await expect(writeFile(join(root, "checkouts", checkoutId, "artifact.md"), "changed\n")).rejects.toThrow();
  });

  test("returns sanitized errors for inaccessible repositories and missing revisions", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(tmpdir(), "concord-runner-"));
    app = await createRunnerApp({ token, checkoutRoot: root, allowLocalRepositories: true, logger: false });
    const headers = { authorization: `Bearer ${token}` };

    const inaccessible = await app.inject({ method: "POST", url: "/repositories/resolve", headers, payload: { url: join(fixture.directory, "missing"), ref: "main", credential: { token: "do-not-leak" } } });
    expect(inaccessible.statusCode).toBe(422);
    expect(inaccessible.body).toContain("repository_unavailable");
    expect(inaccessible.body).not.toContain("do-not-leak");

    const missing = await app.inject({ method: "POST", url: "/repositories/checkout", headers, payload: { url: fixture.directory, revision: "0".repeat(40) } });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain("revision_not_found");
  });

  test("reads the context snapshot from an exact recorded revision", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(tmpdir(), "concord-runner-"));
    app = await createRunnerApp({ token, checkoutRoot: root, allowLocalRepositories: true, logger: false });

    await writeFile(join(fixture.directory, "context", "product", "features", "checkout.md"), "moving branch\n");
    await exec("git", ["commit", "-am", "advance"], { cwd: fixture.directory });
    const response = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: fixture.directory, revision: fixture.revision },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      revision: fixture.revision,
      files: [{ path: "context/product/features/checkout.md", content: "pinned artifact\n" }],
    });

    const missing = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: fixture.directory, revision: "0".repeat(40), credential: { token: "do-not-leak" } },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain("revision_not_found");
    expect(missing.body).not.toContain("do-not-leak");
  });
});
