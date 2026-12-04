import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

test("worktree cleanup removes the expired orphan and preserves the retained thread's uncommitted edits", async ({
  page,
  request,
}) => {
  const workspace = process.env.WORKTREE_RETENTION_WORKSPACE;
  const database = process.env.WORKTREE_RETENTION_DATABASE;
  test.skip(
    !workspace ||
      !database ||
      database !== process.env.DATABASE_URL ||
      !process.env.CONCORD_WORKTREE_ROOT,
    "Requires a disposable API worktree root, indexed Git repo, and workspace administrator",
  );
  const req = createRequire(`${process.cwd()}/apps/api/package.json`);
  const { Pool } = req("pg");
  const db = new Pool({ connectionString: database });
  const { createSessionWorktree } = await import(
    `${process.cwd()}/apps/api/dist/interactive-workbench.js`
  );
  try {
    await page.goto("/login");
    const headers = { origin: new URL(page.url()).origin };
    await page.getByLabel("Email").fill(process.env.FEATURE_REVIEW_EMAIL!);
    await page
      .getByLabel("Password")
      .fill(process.env.FEATURE_REVIEW_PASSWORD!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    const { user } = await (await page.request.get("/api/session")).json();
    const create = async (id: string) =>
      createSessionWorktree({
        workspaceId: workspace,
        threadId: id,
        baseBranch: "main",
        repoCloneUrl: process.env.APP_REPO!,
        pinnedRevision: process.env.IMPACT_CODE!,
        branch: `concord/impl-${id}`,
        username: "fixture",
        token: "unused",
      });
    const retained = crypto.randomUUID(),
      orphan = crypto.randomUUID();
    const live = await create(retained),
      abandoned = await create(orphan);
    const inserted = await db.query(
      `insert into interactive_threads(id,workspace_id,created_by_user_id,agent_profile_id,title,branch,base_revision,worktree_path,storage_path)
      select $1,$2,$3,id,'Retained refund edits',$4,$5,$6,$7 from workspace_agent_profiles where workspace_id=$2 and enabled limit 1`,
      [
        retained,
        workspace,
        user.id,
        `concord/impl-${retained}`,
        live.baseRevision,
        live.worktreePath,
        live.storagePath,
      ],
    );
    expect(inserted.rowCount).toBe(1);
    const file = "src/refund.ts";
    const staged = "// Staged refund note\n",
      edited = `${staged}// Unstaged refund note\n`;
    await writeFile(join(live.worktreePath, file), staged);
    execFileSync("git", ["add", "--", file], { cwd: live.worktreePath });
    await writeFile(join(live.worktreePath, file), edited);
    const attachment = Buffer.from([0, 255, 8, 10]);
    await writeFile(join(live.worktreePath, "untracked.bin"), attachment);
    const old = new Date(Date.now() - 31 * 86400_000);
    for (const tree of [abandoned, live])
      await utimes(join(tree.worktreePath, ".git"), old, old);
    const endpoint = `/api/system/workspaces/${workspace}/worktrees/cleanup`;
    expect(
      (
        await request.post("/api/auth/login", {
          headers,
          data: {
            email: process.env.DIAGNOSTICS_OWNER,
            password: process.env.FEATURE_REVIEW_PASSWORD,
          },
        })
      ).ok(),
    ).toBe(true);
    expect((await request.post(endpoint, { headers, data: {} })).status()).toBe(
      403,
    );
    const sweep = async () => {
      const res = await page.request.post(endpoint, { headers, data: {} });
      expect(res.status(), await res.text()).toBe(200);
      return res.json();
    };
    expect(await sweep()).toEqual({ removed: [orphan] });
    expect(await sweep()).toEqual({ removed: [] });
    await expect(stat(abandoned.worktreePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const registrations = execFileSync(
      "git",
      ["worktree", "list", "--porcelain"],
      { cwd: live.barePath, encoding: "utf8" },
    );
    expect(registrations).toContain(`worktree ${live.worktreePath}\n`);
    expect(registrations).not.toContain(abandoned.worktreePath);
    const detail = await page.request.get(
      `/api/workspaces/${workspace}/workbench/threads/${retained}`,
    );
    expect(detail.ok(), await detail.text()).toBe(true);
    expect((await detail.json()).diff.diff).toContain(
      "+// Unstaged refund note",
    );
    expect(await readFile(join(live.worktreePath, file), "utf8")).toBe(edited);
    expect(
      execFileSync("git", ["show", `:${file}`], {
        cwd: live.worktreePath,
        encoding: "utf8",
      }),
    ).toBe(staged);
    expect(await readFile(join(live.worktreePath, "untracked.bin"))).toEqual(
      attachment,
    );
    console.info("Worktree retention", {
      orphan,
      retained,
      baseRevision: live.baseRevision,
      stagedBytes: staged.length,
      workingBytes: edited.length,
      untrackedBytes: attachment.length,
    });
  } finally {
    await db.end();
  }
});
