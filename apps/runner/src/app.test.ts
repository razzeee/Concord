import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createRunnerApp } from "./app.js";

const exec = promisify(execFile);
const token = "runner-test-token-at-least-24-characters";

let testRoot: string;

async function fixtureRepository() {
  const directory = await mkdtemp(join(testRoot, "werkli-git-fixture-"));
  await exec("git", ["init", "--initial-branch=main", directory]);
  await exec("git", ["config", "user.email", "fixture@example.com"], {
    cwd: directory,
  });
  await exec("git", ["config", "user.name", "Fixture"], { cwd: directory });
  await writeFile(join(directory, "artifact.md"), "first\n");
  await mkdir(join(directory, "context", "product", "features"), {
    recursive: true,
  });
  await writeFile(
    join(directory, "context", "product", "features", "checkout.md"),
    "pinned artifact\n",
  );
  await exec("git", ["add", "."], { cwd: directory });
  await exec("git", ["commit", "-m", "first"], { cwd: directory });
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], {
    cwd: directory,
  });
  return { directory, revision: stdout.trim() };
}

describe("repository runner", () => {
  let app: FastifyInstance | undefined;
  beforeEach(async () => {
    testRoot = await mkdtemp(join(tmpdir(), "werkli-runner-test-"));
    return async () => {
      try {
        await app?.close();
      } finally {
        app = undefined;
        await exec("chmod", ["-R", "u+w", testRoot]);
        await rm(testRoot, { recursive: true, force: true });
      }
    };
  });

  test("execution off keeps Git available without command or preview routes", async () => {
    const fixture = await fixtureRepository();
    vi.stubEnv("WERKLI_EXECUTION_MODE", "off");
    try {
      app = await createRunnerApp({
        token,
        checkoutRoot: testRoot,
        allowLocalRepositories: true,
        logger: false,
      });
      const headers = { authorization: `Bearer ${token}` };
      expect(
        (await app.inject({ url: "/capabilities", headers })).json(),
      ).toMatchObject({ execution: false, workbenchExecution: false });
      for (const url of [
        "/commands/workbench-executions",
        "/commands/executions",
        "/preview",
      ]) {
        expect(
          (await app.inject({ method: "POST", url, headers, payload: {} }))
            .statusCode,
        ).toBe(404);
      }
      const resolved = await app.inject({
        method: "POST",
        url: "/repositories/resolve",
        headers,
        payload: { url: fixture.directory, ref: "main" },
      });
      expect(resolved.json()).toMatchObject({ revision: fixture.revision });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("resolves a local repository and checks out the recorded revision after its branch advances", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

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
    const checkoutId = checkedOut.json<{
      checkoutId: string;
      revision: string;
    }>().checkoutId;
    expect(checkedOut.json()).toMatchObject({ revision: fixture.revision });
    expect(
      await readFile(
        join(root, "checkouts", checkoutId, "artifact.md"),
        "utf8",
      ),
    ).toBe("first\n");
    await expect(
      writeFile(
        join(root, "checkouts", checkoutId, "artifact.md"),
        "changed\n",
      ),
    ).rejects.toThrow();
  });

  test("returns sanitized errors for inaccessible repositories and missing revisions", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };

    const inaccessible = await app.inject({
      method: "POST",
      url: "/repositories/resolve",
      headers,
      payload: {
        url: join(fixture.directory, "missing"),
        ref: "main",
        credential: { token: "do-not-leak" },
      },
    });
    expect(inaccessible.statusCode).toBe(422);
    expect(inaccessible.body).toContain("repository_unavailable");
    expect(inaccessible.body).not.toContain("do-not-leak");

    const missing = await app.inject({
      method: "POST",
      url: "/repositories/checkout",
      headers,
      payload: { url: fixture.directory, revision: "0".repeat(40) },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain("revision_not_found");
  });

  test("reads only requested regular publication attachments at the indexed commit", async () => {
    const { directory } = await fixtureRepository();
    const path = "context/product/features/chart.png";
    const link = "context/product/features/link.png";
    const large = "context/product/features/large.png";
    const cwd = { cwd: directory };
    await writeFile(join(directory, path), Buffer.from([0, 255, 128]));
    await symlink("chart.png", join(directory, link));
    await writeFile(join(directory, large), Buffer.alloc(512 * 1024 + 1));
    await exec("git", ["add", "."], cwd);
    await exec("git", ["commit", "-m", "attachments"], cwd);
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], cwd)
    ).stdout.trim();
    await writeFile(join(directory, path), "new bytes");
    await exec("git", ["commit", "-am", "advance"], cwd);
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    const read = (attachmentPaths: string[]) =>
      app!.inject({
        method: "POST",
        url: "/repositories/snapshot",
        headers: { authorization: `Bearer ${token}` },
        payload: { url: directory, revision, attachmentPaths },
      });
    expect((await read([path, link, large])).json()).toEqual({
      revision,
      files: [],
      attachments: [{ path, base64: "AP+A" }],
    });
    for (const invalid of [
      "context/product/../private.png",
      "context/design/chart.png",
      "context/product/.env",
      "context/product/*.png",
    ]) {
      expect((await read([invalid])).statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  test("reads the context snapshot from an exact recorded revision", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

    await writeFile(
      join(fixture.directory, "context", "product", "features", "checkout.md"),
      "moving branch\n",
    );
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
      files: [
        {
          path: "context/product/features/checkout.md",
          content: "pinned artifact\n",
        },
      ],
    });

    const missing = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        revision: "0".repeat(40),
        credential: { token: "do-not-leak" },
      },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain("revision_not_found");
    expect(missing.body).not.toContain("do-not-leak");
  });

  test("story dates follow the pinned Git history, not the latest repository commit", async () => {
    const { directory, revision: base } = await fixtureRepository();
    const path = "context/product/stories";
    await mkdir(join(directory, path), { recursive: true });
    const commit = async (date: string) => {
      await exec("git", ["add", "."], { cwd: directory });
      await exec("git", ["commit", "-m", date], {
        cwd: directory,
        env: { ...process.env, GIT_COMMITTER_DATE: date },
      });
    };
    const createdAt = "2026-04-01T10:00:00.000Z";
    const updatedAt = "2026-04-02T10:00:00.000Z";
    await writeFile(join(directory, path, "receipt.md"), "first");
    await writeFile(join(directory, path, "payments.md"), "payments");
    await commit(createdAt);
    const first = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
    ).stdout.trim();
    await writeFile(join(directory, path, "receipt.md"), "second");
    await commit(updatedAt);
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
    ).stdout.trim();
    await writeFile(join(directory, path, "receipt.md"), "third");
    await commit("2026-04-03T10:00:00.000Z");
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: directory, revision, includeStoryDates: true },
    });
    expect(response.json().firstParents).toEqual([first, base]);
    expect(response.json().files).toEqual(
      expect.arrayContaining([
        {
          path: `${path}/receipt.md`,
          content: "second",
          storyRevision: revision,
          storyDates: { createdAt, updatedAt },
        },
        {
          path: `${path}/payments.md`,
          content: "payments",
          storyRevision: first,
          storyDates: { createdAt, updatedAt: createdAt },
        },
      ]),
    );
  });

  test("Story decision history separates status and team changes across a rename", async () => {
    const { directory } = await fixtureRepository();
    const cwd = { cwd: directory };
    const path = "context/product/stories/item.md";
    const renamed = "context/product/stories/moved.md";
    await mkdir(join(directory, "context/product/stories"), {
      recursive: true,
    });
    const commit = async () => {
      await exec("git", ["add", "."], cwd);
      await exec("git", ["commit", "-m", "Change Story"], cwd);
      return (await exec("git", ["rev-parse", "HEAD"], cwd)).stdout.trim();
    };
    const story = `---\nid: item\ntype: story\nowners: [Product]\ndelivery: {status: done, assignees: ["@ada@team.example"]}\n---\nPaid\n`;
    await writeFile(join(directory, path), story);
    const original = await commit();
    await writeFile(join(directory, path), story.replace("@ada", "@sam"));
    const team = await commit();
    await exec("git", ["mv", path, renamed], cwd);
    const moved = await commit();
    await writeFile(join(directory, renamed), story);
    const restoredTeam = await commit();
    await writeFile(
      join(directory, renamed),
      story.replace("Product", "Design"),
    );
    const admin = await commit();
    await writeFile(
      join(directory, renamed),
      story
        .replace("done", "in-progress")
        .replace("@ada", "@lee")
        .replace("Paid", "Refunded"),
    );
    const changed = await commit();
    await writeFile(join(directory, renamed), story);
    const restored = await commit();
    await writeFile(
      join(directory, renamed),
      story.replace(/^delivery:.*\n/m, ""),
    );
    const absent = await commit();
    const sam = story.replace("@ada", "@sam");
    await writeFile(join(directory, renamed), sam);
    const reinstated = await commit();
    await writeFile(
      join(directory, renamed),
      story.replace(/^delivery:.*$/m, "delivery: null"),
    );
    await commit();
    await writeFile(join(directory, renamed), sam);
    const invalid = await commit();
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    for (const [revision, assignment, status] of [
      [team, team, original],
      [moved, team, original],
      [restoredTeam, restoredTeam, original],
      [admin, restoredTeam, original],
      [changed, changed, changed],
      [restored, restored, restored],
      [invalid, invalid, invalid],
      [reinstated, reinstated, reinstated],
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/repositories/snapshot",
        headers: { authorization: `Bearer ${token}` },
        payload: { url: directory, revision, includeStoryDates: true },
      });
      const file = response
        .json()
        .files.find(
          (item: { path: string }) =>
            item.path === path || item.path === renamed,
        );
      expect(file.storyRevision).toBe(revision);
      if (revision === invalid)
        expect(file.storyAssignmentHistory).toBeUndefined();
      if (revision === reinstated)
        expect(file.storyAssignmentHistory?.slice(0, 2)).toEqual([
          { revision: absent, added: ["@sam@team.example"] },
          { revision: restored, added: [], removed: ["@ada@team.example"] },
        ]);
      if (revision === restored)
        expect(file.storyAssignmentHistory.slice(0, 2)).toEqual([
          {
            revision: changed,
            added: ["@ada@team.example"],
            removed: ["@lee@team.example"],
          },
          {
            revision: admin,
            added: ["@lee@team.example"],
            removed: ["@ada@team.example"],
          },
        ]);
      if (revision === admin)
        expect(file.storyAssignmentHistory).toEqual([
          { revision: restoredTeam, added: [] },
          {
            revision: moved,
            added: ["@ada@team.example"],
            removed: ["@sam@team.example"],
          },
          { revision: team, added: [] },
          {
            revision: original,
            added: ["@sam@team.example"],
            removed: ["@ada@team.example"],
          },
        ]);
      expect(file.storyDecisionRevision ?? file.storyRevision).toBe(assignment);
      expect(
        file.storyReviewStatusRevision ??
          file.storyStatusRevision ??
          file.storyDecisionRevision ??
          file.storyRevision,
      ).toBe(status);
      expect(
        file.storyStatusRevision ??
          file.storyDecisionRevision ??
          file.storyRevision,
      ).toBe(status);
    }
  });

  test("Story decision history crosses only administrative edits", async () => {
    const { directory } = await fixtureRepository();
    const path = "context/product/stories/receipt.md";
    await mkdir(join(directory, "context/product/stories"), {
      recursive: true,
    });
    const commit = async (
      owner: string,
      team: string,
      criterion = "Paid",
      status = "done",
    ) => {
      await writeFile(
        join(directory, path),
        `---\nid: receipt\ntype: story\nowners: [${owner}]\ndelivery: {status: ${status}, assignees: ["@${team}@team.example"]}\n---\n${criterion}\n`,
      );
      await exec("git", ["add", "."], { cwd: directory });
      await exec("git", ["commit", "-m", "Update Story"], { cwd: directory });
      return (
        await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
      ).stdout.trim();
    };
    const original = await commit("Product", "Sam");
    const admin = await commit("Design", "Sam");
    const later = await commit("Operations", "Sam");
    const removed = await commit("Operations", "Ada");
    const restored = await commit("Operations", "Sam");
    const quoted = await commit("Operations", "Sam", "Paid", '"done"');
    const edited = await commit("Design", "Sam", "Cancelled");
    const formatted = await commit("Design", "Sam", "Cancelled", '"done"');
    const final = await commit("Product", "Sam", "Cancelled");
    const restoredCriteria = await commit("Product", "Sam");
    await commit("Design", "Sam", "x".repeat(513 * 1024));
    const afterLargeFile = await commit("Design", "Sam");
    const owners = [];
    for (let i = 0; i < 33; i++) owners.push(await commit(`Team${i}`, "Sam"));
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    for (const [revision, decision] of [
      [admin, original],
      [later, original],
      [restored, restored],
      [quoted, restored],
      [edited, edited],
      [formatted, edited],
      [final, edited],
      [restoredCriteria, restoredCriteria],
      [afterLargeFile, afterLargeFile],
      [owners[7], afterLargeFile],
      [owners[8], afterLargeFile],
      [owners[31], afterLargeFile],
      [owners[32], owners[0]],
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/repositories/snapshot",
        headers: { authorization: `Bearer ${token}` },
        payload: { url: directory, revision, includeStoryDates: true },
      });
      const file = response
        .json()
        .files.find((item: { path: string }) => item.path === path);
      expect(file.storyRevision).toBe(revision);
      expect(file.storyDecisionRevision ?? file.storyRevision).toBe(decision);
      if (revision === quoted) {
        expect(file.storyStatusRevision).toBe(original);
        expect(file.storyAssignmentHistory.slice(0, 2)).toEqual([
          { revision: restored, added: [] },
          {
            revision: removed,
            added: ["@Sam@team.example"],
            removed: ["@Ada@team.example"],
          },
        ]);
      }
      if (
        revision === edited ||
        revision === formatted ||
        revision === restoredCriteria
      )
        expect(file.storyReviewStatusRevision).toBe(original);
    }
  });

  test("a small snapshot retains story dates beyond 8 MiB of Git history", async () => {
    const { directory } = await fixtureRepository();
    const path = "context/product/stories/receipt.md";
    const changes = (mark: number) =>
      Array.from(
        { length: 450 },
        (_, i) =>
          `M 100644 :${mark} context/product/stories/${"x".repeat(180)}${i}.md\n`,
      ).join("");
    const versions = [changes(1), changes(2)];
    const history = exec("git", ["fast-import", "--quiet"], { cwd: directory });
    const commit = (time: number, files: string) =>
      `commit refs/heads/history\ncommitter Editor <editor@example.com> ${time} +0000\ndata 4\nedit\n${files}\n`;
    history.child.stdin!.end(
      "blob\nmark :1\ndata 1\nx\nblob\nmark :2\ndata 1\ny\n" +
        commit(1700000000, `M 100644 :1 ${path}\n`) +
        Array.from({ length: 100 }, (_, i) =>
          commit(1700000001 + i, versions[i % 2]!),
        ).join("") +
        commit(1700000101, `deleteall\nM 100644 :1 ${path}\n`) +
        Array.from({ length: 156 }, (_, i) => commit(1700000102 + i, "")).join(
          "",
        ),
    );
    await history;
    const revision = (
      await exec("git", ["rev-parse", "history"], { cwd: directory })
    ).stdout.trim();
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: { url: directory, revision, includeStoryDates: true },
    });
    expect(response.json().firstParents).toHaveLength(256);
    const ancestor = async (distance: number) =>
      (
        await exec("git", ["rev-parse", `history~${distance}`], {
          cwd: directory,
        })
      ).stdout.trim();
    const inside = await ancestor(256);
    const beyond = await ancestor(257);
    const unrelated = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
    ).stdout.trim();
    const check = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: directory,
        revision,
        firstParentCandidates: [inside, beyond, unrelated],
      },
    });
    expect(check.json()).toEqual({
      revision,
      files: [],
      firstParents: [inside, beyond],
    });
    expect(response.json().firstParents.at(-1)).toBe(
      (
        await exec("git", ["rev-parse", "history~256"], { cwd: directory })
      ).stdout.trim(),
    );
    expect(response.json().files).toEqual([
      {
        path,
        content: "x",
        storyRevision: expect.stringMatching(/^[0-9a-f]{40}$/),
        storyDates: {
          createdAt: "2023-11-14T22:13:20.000Z",
          updatedAt: "2023-11-14T22:13:20.000Z",
        },
      },
    ]);
  });

  test("reads only repository guidance at the pinned revision", async () => {
    const fixture = await fixtureRepository();
    const dir = join(fixture.directory, ".agents/skills/ship");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "Ship instructions");
    await mkdir(join(fixture.directory, ".concord"));
    await mkdir(join(fixture.directory, ".werkli"));
    await writeFile(
      join(fixture.directory, ".werkli/skill-adoptions.json"),
      "{}",
    );
    await writeFile(
      join(fixture.directory, ".concord/skill-adoptions.json"),
      "{}",
    );
    await writeFile(join(fixture.directory, "design.md"), "Design conventions");
    await writeFile(join(fixture.directory, "skills-lock.json"), "{}");
    await symlink("artifact.md", join(fixture.directory, "AGENTS.md"));
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["commit", "-m", "guidance"], { cwd: fixture.directory });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], {
      cwd: fixture.directory,
    });
    app = await createRunnerApp({
      token,
      checkoutRoot: await mkdtemp(join(testRoot, "werkli-runner-")),
      allowLocalRepositories: true,
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/repositories/snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        revision: stdout.trim(),
        guidanceRepositoryId: "ba9e9a43-0188-481e-8570-0d4f76175ae6",
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().files).toEqual([
      { path: ".agents/skills/ship/SKILL.md", content: "Ship instructions" },
      { path: ".concord/skill-adoptions.json", content: "{}" },
      { path: ".werkli/skill-adoptions.json", content: "{}" },
      { path: "design.md", content: "Design conventions" },
      { path: "skills-lock.json", content: "{}" },
    ]);
  });

  test("reads an application snapshot from the exact revision and reports aggregate exclusions", async () => {
    const fixture = await fixtureRepository();
    const submodule = await fixtureRepository();
    await mkdir(join(fixture.directory, "src"));
    await mkdir(join(fixture.directory, "dist"));
    await writeFile(
      join(fixture.directory, "src", "main.ts"),
      "export const version = 'old';\n",
    );
    await writeFile(
      join(fixture.directory, "notes.odd"),
      "unsupported text stays searchable\n",
    );
    await writeFile(
      join(fixture.directory, "image.bin"),
      Buffer.from([0, 1, 2]),
    );
    await writeFile(
      join(fixture.directory, "invalid-utf8.txt"),
      Buffer.from([0xc3, 0x28]),
    );
    await writeFile(
      join(fixture.directory, "large.txt"),
      "x".repeat(1024 * 1024 + 1),
    );
    await writeFile(
      join(fixture.directory, "dist", "bundle.js"),
      "generated\n",
    );
    await writeFile(join(fixture.directory, ".gitignore"), "ignored.log\n");
    await writeFile(join(fixture.directory, "ignored.log"), "forced\n");
    await writeFile(
      join(fixture.directory, ".env.production"),
      "TOKEN=do-not-return\n",
    );
    await symlink("artifact.md", join(fixture.directory, "linked.md"));
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["add", "--force", "ignored.log"], {
      cwd: fixture.directory,
    });
    await exec(
      "git",
      [
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${submodule.revision},vendor/submodule`,
      ],
      { cwd: fixture.directory },
    );
    await exec("git", ["commit", "-m", "application snapshot"], {
      cwd: fixture.directory,
    });
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.directory })
    ).stdout.trim();

    await writeFile(
      join(fixture.directory, "src", "main.ts"),
      "export const version = 'new';\n",
    );
    await exec("git", ["commit", "-am", "advance"], { cwd: fixture.directory });
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const response = await app.inject({
      method: "POST",
      url: "/repositories/application-snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        revision,
        isolationKey: crypto.randomUUID(),
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      revision,
      files: [
        {
          path: ".gitignore",
          content: "ignored.log\n",
          byteCount: 12,
          language: null,
        },
        {
          path: "artifact.md",
          content: "first\n",
          byteCount: 6,
          language: "markdown",
        },
        {
          path: "context/product/features/checkout.md",
          content: "pinned artifact\n",
          byteCount: 16,
          language: "markdown",
        },
        {
          path: "notes.odd",
          content: "unsupported text stays searchable\n",
          byteCount: 34,
          language: null,
        },
        {
          path: "src/main.ts",
          content: "export const version = 'old';\n",
          byteCount: 30,
          language: "typescript",
        },
      ],
      coverage: {
        totalFileCount: 13,
        indexedFileCount: 5,
        excludedFileCount: 8,
        exclusionCounts: {
          binary: 2,
          oversized: 1,
          generated: 1,
          ignored: 1,
          policyDenied: 2,
          symlink: 1,
        },
      },
    });
    expect(response.body).not.toContain("do-not-return");
    expect(response.body).not.toContain(".env.production");
    expect(await readdir(join(root, "application-checkouts"))).toEqual([]);
  });

  test("removes a disposable application checkout when the included content is too large", async () => {
    const fixture = await fixtureRepository();
    await mkdir(join(fixture.directory, "bulk"));
    await Promise.all(
      Array.from({ length: 33 }, (_, index) =>
        writeFile(
          join(fixture.directory, "bulk", `${index}.txt`),
          "x".repeat(1024 * 1024),
        ),
      ),
    );
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["commit", "-m", "oversized aggregate"], {
      cwd: fixture.directory,
    });
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.directory })
    ).stdout.trim();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/repositories/application-snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        revision,
        isolationKey: crypto.randomUUID(),
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: { code: "snapshot_too_large" },
    });
    expect(await readdir(join(root, "application-checkouts"))).toEqual([]);
  });

  test("rejects more than 10,000 tracked application snapshot candidates instead of truncating", async () => {
    const fixture = await fixtureRepository();
    await mkdir(join(fixture.directory, "many"));
    await Promise.all(
      Array.from({ length: 9_999 }, (_, index) =>
        writeFile(join(fixture.directory, "many", `${index}.txt`), ""),
      ),
    );
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["commit", "-m", "too many files"], {
      cwd: fixture.directory,
    });
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.directory })
    ).stdout.trim();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/repositories/application-snapshot",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        revision,
        isolationKey: crypto.randomUUID(),
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: { code: "snapshot_too_large" },
    });
    expect(await readdir(join(root, "application-checkouts"))).toEqual([]);
  });

  test("namespaces application mirrors by isolation key and repository URL", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const request = (isolationKey: string) =>
      app!.inject({
        method: "POST",
        url: "/repositories/application-snapshot",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: fixture.directory,
          revision: fixture.revision,
          isolationKey,
        },
      });

    const first = await request("11111111-1111-4111-8111-111111111111");
    const second = await request("22222222-2222-4222-8222-222222222222");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(await readdir(join(root, "application-repositories"))).toHaveLength(
      2,
    );
  });

  test("previews the exact file diff and publishes one deterministic branch commit after retry", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const headers = { authorization: `Bearer ${token}` };
    const path = "context/product/features/checkout.md";
    const content = "published artifact\n";

    const preview = await app.inject({
      method: "POST",
      url: "/repositories/draft-preview",
      headers,
      payload: { path, baseContent: "pinned artifact\n", content },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json<{ diff: string }>().diff).toContain(
      "-pinned artifact\n+published artifact",
    );

    const payload = {
      url: fixture.directory,
      ref: "main",
      revision: fixture.revision,
      draftId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      path,
      content,
      authoredAt: "2026-09-03T09:00:00.000Z",
      authorName: "Product Author",
      authorEmail: "author@example.com",
    };
    const publish = () =>
      app!.inject({
        method: "POST",
        url: "/repositories/publish-draft",
        headers,
        payload,
      });
    const first = await publish();
    const retry = await publish();

    expect(first.statusCode, first.body).toBe(201);
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json()).toEqual(first.json());
    const published = first.json<{
      branch: string;
      revision: string;
      content: string;
    }>();
    expect(published).toMatchObject({
      branch: `werkli/drafts/${payload.draftId}-${payload.operationId}`,
      content,
    });
    expect(
      (
        await exec("git", ["show", `${published.revision}:${path}`], {
          cwd: fixture.directory,
        })
      ).stdout,
    ).toBe(content);
    expect(preview.json<{ diff: string }>().diff).toBe(
      (
        await exec(
          "git",
          ["diff", fixture.revision, published.revision, "--", path],
          { cwd: fixture.directory },
        )
      ).stdout,
    );
    expect(
      (
        await exec("git", ["rev-list", "--count", published.branch], {
          cwd: fixture.directory,
        })
      ).stdout.trim(),
    ).toBe("2");
    const legacyBranch = `concord/drafts/${payload.draftId}-${payload.operationId}`;
    await exec("git", ["branch", "-m", published.branch, legacyBranch], {
      cwd: fixture.directory,
    });
    const git = (args: string[]) =>
      exec("git", args, { cwd: fixture.directory });
    const message = (await git(["log", "-1", "--format=%B", legacyBranch]))
      .stdout;
    expect(message).toContain(`Werkli-Operation: ${payload.operationId}`);
    const legacyRevision = (
      await git([
        "commit-tree",
        `${legacyBranch}^{tree}`,
        "-p",
        fixture.revision,
        "-m",
        message.replace("Werkli-Operation:", "Concord-Operation:"),
      ])
    ).stdout.trim();
    await git(["update-ref", `refs/heads/${legacyBranch}`, legacyRevision]);
    const recovered = await publish();
    expect(recovered.json()).toEqual({
      ...published,
      branch: legacyBranch,
      revision: legacyRevision,
    });
    expect(
      (
        await exec("git", ["branch", "--list", published.branch], {
          cwd: fixture.directory,
        })
      ).stdout,
    ).toBe("");
    await exec("git", ["branch", published.branch, legacyBranch], {
      cwd: fixture.directory,
    });
    const ambiguous = await publish();
    expect(ambiguous.statusCode).toBe(409);
    expect(ambiguous.json().error.code).toBe("publication_conflict");
  });

  test("direct story publication advances the pinned source once with exact Git read-back", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-story-publication-"));
    const remote = join(root, "remote.git");
    await exec("git", ["clone", "--bare", fixture.directory, remote]);
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const path = "context/product/stories/story-outcome.md";
    const content =
      "---\nid: story-outcome\ntype: story\ntitle: Outcome\nstatus: proposed\nowners: [po@example.com]\ncapabilities: [product]\nrelationships: []\n---\n## Description\nAn outcome.\n\n## Acceptance criteria\n- A condition.\n";
    const payload = {
      url: remote,
      ref: "main",
      revision: fixture.revision,
      draftId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      path,
      content,
      authoredAt: "2026-09-15T09:00:00.000Z",
      authorName: "Product Author",
      authorEmail: "author@example.com",
      advanceSource: true,
    };
    const first = await app.inject({
      method: "POST",
      url: "/repositories/publish-draft",
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(first.statusCode, first.body).toBe(201);
    const retry = await app.inject({
      method: "POST",
      url: "/repositories/publish-draft",
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(retry.json()).toEqual(first.json());
    expect(
      (
        await exec("git", ["--git-dir", remote, "rev-parse", "main"])
      ).stdout.trim(),
    ).toBe(first.json().revision);
    expect(
      (await exec("git", ["--git-dir", remote, "show", `main:${path}`])).stdout,
    ).toBe(content);
    expect(
      (
        await exec("git", ["--git-dir", remote, "rev-list", "--count", "main"])
      ).stdout.trim(),
    ).toBe("2");
  });

  test("a review update advances only the reviewed branch and a competing editor keeps their commit", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-review-update-"));
    const remote = join(root, "remote.git");
    await exec("git", ["clone", "--bare", fixture.directory, remote]);
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const publish = (
      ref: string,
      revision: string,
      content: string,
      operationId: string,
      advanceSource: boolean,
    ) =>
      app!.inject({
        method: "POST",
        url: "/repositories/publish-draft",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: remote,
          ref,
          revision,
          content,
          operationId,
          advanceSource,
          draftId,
          path: "context/product/features/refunds.md",
          authoredAt: "2026-09-15T09:00:00.000Z",
          authorName: "Review editor",
          authorEmail: "editor@example.test",
        },
      });
    const draftId = crypto.randomUUID();
    const first = await publish(
      "main",
      fixture.revision,
      "Initial proposal.\n",
      crypto.randomUUID(),
      false,
    );
    expect(first.statusCode, first.body).toBe(201);
    const { branch, revision } = first.json();
    const updateId = crypto.randomUUID();
    const update = () =>
      publish(branch, revision, "Revised proposal.\n", updateId, true);
    const accepted = await update();
    expect(accepted.statusCode, accepted.body).toBe(201);
    expect((await update()).json()).toEqual(accepted.json());
    expect(
      (
        await publish(
          branch,
          revision,
          "Competing proposal.\n",
          crypto.randomUUID(),
          true,
        )
      ).statusCode,
    ).toBe(409);
    const rev = async (ref: string) =>
      (
        await exec("git", ["--git-dir", remote, "rev-parse", ref])
      ).stdout.trim();
    expect(await rev("main")).toBe(fixture.revision);
    expect(await rev(branch)).toBe(accepted.json().revision);
    expect(await rev(`${branch}^`)).toBe(revision);
  });

  test.each(["extra-file", "extra-parent", "mode"])(
    "rejects a recovered publication branch with an unvalidated %s",
    async (alteration) => {
      const fixture = await fixtureRepository();
      const root = await mkdtemp(join(testRoot, "werkli-recovered-"));
      app = await createRunnerApp({
        token,
        checkoutRoot: root,
        allowLocalRepositories: true,
        logger: false,
      });
      const payload = {
        url: fixture.directory,
        ref: "main",
        revision: fixture.revision,
        draftId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        path: "context/product/stories/story-safe.md",
        content: "Expected story bytes\n",
        authoredAt: "2026-09-15T09:00:00.000Z",
        authorName: "Product Author",
        authorEmail: "author@example.com",
      };
      const request = (advanceSource: boolean) =>
        app!.inject({
          method: "POST",
          url: "/repositories/publish-draft",
          headers: { authorization: `Bearer ${token}` },
          payload: { ...payload, advanceSource },
        });
      const published = (await request(false)).json();
      const git = (args: string[]) =>
        exec("git", args, { cwd: fixture.directory });
      await git(["checkout", "--detach", published.branch]);
      if (alteration === "extra-parent") {
        const tree = (
          await git(["rev-parse", `${published.branch}^{tree}`])
        ).stdout.trim();
        const other = (
          await git([
            "commit-tree",
            tree,
            "-p",
            fixture.revision,
            "-m",
            "Other commit",
          ])
        ).stdout.trim();
        const merged = (
          await git([
            "commit-tree",
            tree,
            "-p",
            fixture.revision,
            "-p",
            other,
            "-m",
            `Concord-Operation: ${payload.operationId}`,
          ])
        ).stdout.trim();
        await git(["update-ref", `refs/heads/${published.branch}`, merged]);
      } else {
        if (alteration === "extra-file") {
          await writeFile(
            join(fixture.directory, "unvalidated.txt"),
            "Unexpected\n",
          );
          await git(["add", "unvalidated.txt"]);
        } else await git(["update-index", "--chmod=+x", payload.path]);
        await git(["commit", "--amend", "--no-edit"]);
        await git(["update-ref", `refs/heads/${published.branch}`, "HEAD"]);
      }
      const recovered = await request(true);
      expect(recovered.statusCode, recovered.body).toBe(409);
      expect((await git(["rev-parse", "main"])).stdout.trim()).toBe(
        fixture.revision,
      );
    },
  );

  test("a source CAS failure can rebase and publish a new operation without rewriting the old branch", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-republish-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    const payload = {
      url: fixture.directory,
      ref: "main",
      revision: fixture.revision,
      draftId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      path: "context/product/stories/story-retry.md",
      content: "Story\n",
      authoredAt: "2026-09-15T09:00:00.000Z",
      authorName: "Product Author",
      authorEmail: "author@example.com",
    };
    const request = (body: typeof payload & { advanceSource?: boolean }) =>
      app!.inject({
        method: "POST",
        url: "/repositories/publish-draft",
        headers: { authorization: `Bearer ${token}` },
        payload: body,
      });
    const old = (await request(payload)).json();
    await writeFile(join(fixture.directory, "upstream.txt"), "Upstream\n");
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["commit", "-m", "Another publication"], {
      cwd: fixture.directory,
    });
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.directory })
    ).stdout.trim();
    await exec("git", ["checkout", "--detach"], { cwd: fixture.directory });
    expect(
      (await request({ ...payload, advanceSource: true })).statusCode,
    ).toBe(409);
    const rebased = {
      ...payload,
      revision,
      operationId: crypto.randomUUID(),
      advanceSource: true,
    };
    const result = await request(rebased);
    expect(result.statusCode, result.body).toBe(201);
    expect((await request(rebased)).json()).toEqual(result.json());
    expect(result.json().branch).not.toBe(old.branch);
    expect(
      (
        await exec("git", ["rev-parse", old.branch], { cwd: fixture.directory })
      ).stdout.trim(),
    ).toBe(old.revision);
    expect(
      (
        await exec("git", ["show", "main:upstream.txt"], {
          cwd: fixture.directory,
        })
      ).stdout,
    ).toBe("Upstream\n");
    expect(
      (
        await exec("git", ["show", `main:${payload.path}`], {
          cwd: fixture.directory,
        })
      ).stdout,
    ).toBe(payload.content);
  });

  test("rejects stale draft publication without creating a branch", async () => {
    const fixture = await fixtureRepository();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });
    await writeFile(join(fixture.directory, "artifact.md"), "advanced\n");
    await exec("git", ["commit", "-am", "advance"], { cwd: fixture.directory });
    const draftId = crypto.randomUUID();
    const operationId = crypto.randomUUID();

    const response = await app.inject({
      method: "POST",
      url: "/repositories/publish-draft",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        ref: "main",
        revision: fixture.revision,
        draftId,
        operationId,
        path: "context/product/features/checkout.md",
        content: "stale\n",
        authoredAt: "2026-09-03T09:00:00.000Z",
        authorName: "Product Author",
        authorEmail: "author@example.com",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: "stale_base" } });
    await expect(
      exec("git", ["rev-parse", `werkli/drafts/${draftId}-${operationId}`], {
        cwd: fixture.directory,
      }),
    ).rejects.toThrow();
  });

  test("does not follow repository symlinks while writing a draft", async () => {
    const fixture = await fixtureRepository();
    const outside = await mkdtemp(join(testRoot, "werkli-runner-outside-"));
    await symlink(
      outside,
      join(fixture.directory, "context", "product", "decisions"),
    );
    await exec("git", ["add", "."], { cwd: fixture.directory });
    await exec("git", ["commit", "-m", "symlink"], { cwd: fixture.directory });
    const revision = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.directory })
    ).stdout.trim();
    const root = await mkdtemp(join(testRoot, "werkli-runner-"));
    app = await createRunnerApp({
      token,
      checkoutRoot: root,
      allowLocalRepositories: true,
      logger: false,
    });

    const response = await app.inject({
      method: "POST",
      url: "/repositories/publish-draft",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: fixture.directory,
        ref: "main",
        revision,
        draftId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        path: "context/product/decisions/security.md",
        content: "blocked\n",
        authoredAt: "2026-09-03T09:00:00.000Z",
        authorName: "Product Author",
        authorEmail: "author@example.com",
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: { code: "invalid_snapshot" },
    });
    await expect(
      readFile(join(outside, "security.md"), "utf8"),
    ).rejects.toThrow();
  });
});
