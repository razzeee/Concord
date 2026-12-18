import { spawn, execFile, execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openAccountSettings } from "./account-menu";

test("confirm a Linux CLI Runner and revoke its live connection", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(process.platform !== "linux");
  test.setTimeout(60_000);
  await page.emulateMedia({
    colorScheme: testInfo.project.name === "narrow" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const login = await page.request.post("/api/auth/login", {
    headers: { origin: baseURL! },
    data: {
      email: process.env.BOOTSTRAP_EMAIL ?? "admin@example.com",
      password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
    },
  });
  expect(login.ok()).toBe(true);
  const workspace = await (
    await page.request.post("/api/workspaces", {
      headers: { origin: baseURL! },
      data: {
        name: "Runner pilot",
        slug: `pilot-${crypto.randomUUID()}`,
        capabilities: ["core"],
      },
    })
  ).json();
  const actor = (await (await page.request.get("/api/session")).json()).user;
  await page.goto("/");
  await openAccountSettings(page);
  await page.getByRole("link", { name: "Runners", exact: true }).click();
  await expect(page).toHaveURL(/\/-\/settings\/runners$/);
  await page.reload();
  const section = page.getByRole("region", { name: "Runners" });
  const command = `pnpm --filter @concord/agents... build &&\nnode scripts/personal-runner.mjs pair '${baseURL}'`;
  await expect(section).toContainText(command);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await section.getByTitle("Copy command").click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(command);
  await page.screenshot({
    path: testInfo.outputPath("setup.png"),
    scale: "css",
  });
  const home = await mkdtemp(join(tmpdir(), "concord-device-"));
  const device = spawn(
    process.execPath,
    ["scripts/personal-runner.mjs", "pair", baseURL!, "  Linux laptop  "],
    {
      env: {
        ...process.env,
        XDG_STATE_HOME: home,
        DBUS_SESSION_BUS_ADDRESS: "",
      },
    },
  );
  const exit = once(device, "exit");
  let output = "";
  device.stdout.on("data", (chunk) => (output += chunk));
  try {
    await expect.poll(() => output.includes("Pairing code: ")).toBe(true);
    expect(output).toContain(`${baseURL}/-/settings/runners`);
    const code = output.match(/Pairing code: ([a-f0-9]{32})/)![1]!;
    await section.getByLabel("Pairing code").fill(code);
    await section.getByRole("button", { name: "Pair runner" }).click();
    const row = section
      .getByRole("listitem")
      .filter({ hasText: output.match(/Runner ID: ([a-f0-9]{8})/)![1]! });
    await expect(row).toContainText("Connected via WebSocket", {
      timeout: 12000,
    });
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath("connected.png"),
      scale: "css",
    });
    await section.getByLabel("Runner workspace").selectOption(workspace.id);
    await row.getByRole("button", { name: "Share" }).click();
    await row.getByLabel("Member email").fill(actor.email);
    await row.getByRole("button", { name: "Grant access" }).click();
    await expect(row).toContainText(`Shared with ${actor.name}`);
    await row.screenshot({ path: testInfo.outputPath("shared.png") });
    await expect(section).toContainText("Local worktree");
    await expect(section).toContainText("disk space");
    await section.getByRole("button", { name: "Prefer", exact: true }).click();
    const clear = section.getByRole("button", { name: "Clear preference" });
    await expect(clear).toBeVisible();
    await clear.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath("preferred.png"),
      scale: "css",
    });
    await row.getByRole("button", { name: "Edit limits" }).click();
    await row.getByLabel("Memory in MiB").fill("128");
    await row.getByRole("button", { name: "Save limits" }).click();
    await expect(row).toContainText("too little memory");
    await expect(
      section.getByRole("button", { name: "Request worktree" }),
    ).toHaveCount(0);
    await row.getByRole("button", { name: "Edit limits" }).click();
    await row.getByLabel("Memory in MiB").fill("1024");
    await row.getByRole("button", { name: "Save limits" }).click();
    await row.getByRole("button", { name: "Pause" }).click();
    await expect(row).toContainText("runner is paused");
    await row.getByRole("button", { name: "Resume" }).click();
    await expect(row).not.toContainText("runner is paused");
    const repo = join(home, "checkout");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", repo]);
    await writeFile(join(repo, "story"), "committed");
    git("add", "story");
    git(
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=owner@example.com",
      "commit",
      "-qm",
      "Base",
    );
    await writeFile(join(repo, "story"), "staged");
    git("add", "story");
    await writeFile(join(repo, "story"), "draft");
    await writeFile(join(repo, "private"), "untracked");
    const runnerId = output.match(/Runner ID: ([a-f0-9-]+)/)![1]!;
    const requestCopy = async () => {
      const response = page.waitForResponse((r) =>
        r.url().endsWith("/personal-runners/worktrees"),
      );
      await section.getByRole("button", { name: "Request worktree" }).click();
      const { threadId } = await (await response).json();
      await expect(section).toContainText(threadId);
      return threadId;
    };
    const prepare = async (thread: string, source = repo) =>
      (
        await promisify(execFile)(
          process.execPath,
          ["scripts/personal-runner.mjs", "prepare", runnerId, thread, source],
          {
            env: {
              ...process.env,
              XDG_STATE_HOME: home,
              DBUS_SESSION_BUS_ADDRESS: "",
            },
          },
        )
      ).stdout.trim();
    const failed = await requestCopy();
    await expect(prepare(failed, join(repo, "story"))).rejects.toThrow();
    const devices = await (
      await page.request.get("/api/account/runners")
    ).json();
    expect(
      devices.find((r: { id: string }) => r.id === runnerId).capacity.failures,
    ).toEqual([{ kind: "worktree", at: expect.any(String) }]);
    await expect(row).toContainText("Worktree failed", { timeout: 10000 });
    expect(await row.textContent()).not.toContain(home);
    const firstId = await requestCopy();
    const first = await prepare(firstId);
    await writeFile(join(first, "story"), "first thread");
    await expect(prepare(firstId)).rejects.toThrow();
    const second = await prepare(await requestCopy());
    expect(await readFile(join(second, "story"), "utf8")).toBe("committed");
    await expect(readFile(join(second, "private"))).rejects.toThrow();
    expect(await readFile(join(first, "story"), "utf8")).toBe("first thread");
    expect(await readFile(join(repo, "story"), "utf8")).toBe("draft");
    expect(git("show", ":story")).toBe("staged");
    expect(await readFile(join(repo, "private"), "utf8")).toBe("untracked");
    const pending = await requestCopy();
    await row.getByRole("button", { name: "Remove access" }).click();
    await expect(section).toContainText("no longer have access");
    await expect(prepare(pending)).rejects.toThrow();
    await clear.click();
    await expect(clear).toHaveCount(0);
    await row.getByRole("button", { name: "Share" }).click();
    await row.getByLabel("Grant access to").selectOption("workspace");
    await row.getByRole("button", { name: "Grant access" }).click();
    await expect(row).toContainText("Shared with the entire workspace");
    await row.getByRole("button", { name: "Remove access" }).click();
    await expect(row).not.toContainText("Shared with the entire workspace");
    await row.getByRole("button", { name: "Revoke" }).press("Enter");
    await row.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toContainText("Connected via WebSocket");
    await row.getByRole("button", { name: "Revoke" }).click();
    const confirm = row.getByRole("button", { name: "Confirm revocation" });
    await page.route(
      "**/api/account/runners/*",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Try again later" } },
        }),
      { times: 1 },
    );
    await confirm.click();
    const failure = section.getByText("Try again later");
    await expect(failure).toBeVisible();
    await confirm.click();
    await expect(row).toContainText("Revoked");
    await expect(failure).toHaveCount(0);
    expect((await exit)[0]).toBe(1);
  } finally {
    if (device.exitCode === null) device.kill();
    await rm(home, { recursive: true, force: true });
  }
});

test("share an Organization runner and see active Schedules before removing access", async ({
  page,
  baseURL,
}, testInfo) => {
  await page.emulateMedia({
    colorScheme: testInfo.project.name === "narrow" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const post = async (path: string, data: object) => {
    const response = await page.request.post(path, {
      headers: { origin: baseURL! },
      data,
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  await post("/api/auth/login", {
    email: process.env.BOOTSTRAP_EMAIL ?? "admin@example.com",
    password: process.env.BOOTSTRAP_PASSWORD ?? "acceptance-password",
  });
  const { id: organizationId } = await post("/api/organizations", {
    name: "Studio",
  });
  const { id: workspaceId } = await post("/api/workspaces", {
    name: "Design",
    slug: `design-${crypto.randomUUID()}`,
    capabilities: ["core"],
    organizationId,
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x!;
  const name = "Studio laptop";
  const signature = sign(
    null,
    Buffer.from(JSON.stringify(["pair", name, key])),
    privateKey,
  ).toString("base64url");
  const { code, id } = await post("/api/runner-devices/pair", {
    name,
    key,
    signature,
  });
  await page.route("**/api/account/runners", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const workspace = json
      .find((r: { id: string }) => r.id === id)
      ?.organization?.workspaces.find(
        (w: { id: string }) => w.id === workspaceId,
      );
    if (workspace?.grantId) workspace.schedules = ["Weekly review"];
    await route.fulfill({ response, json });
  });
  await page.goto("/");
  await openAccountSettings(page);
  await page.getByRole("link", { name: "Runners", exact: true }).click();
  const section = page.getByRole("region", { name: /runners/i });
  await expect(section.getByLabel("Runner owner")).toBeAttached();
  await section.getByLabel("Runner owner").selectOption(organizationId);
  await section.getByLabel("Pairing code").fill(code);
  await section.getByRole("button", { name: "Pair runner" }).click();
  const row = section.getByRole("listitem").filter({ hasText: id.slice(0, 8) });
  await expect(row).toContainText("Design");
  const grant = row.getByRole("button", { name: "Grant access" });
  await grant.click();
  await expect(row).toContainText("Weekly review");
  await row.getByRole("button", { name: "Pause" }).click();
  await expect(row).toContainText("runner is paused");
  await row.getByRole("button", { name: "Resume" }).click();
  await expect(row).not.toContainText("runner is paused");
  await row.getByRole("button", { name: "Edit limits" }).click();
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("organization.png"),
    scale: "css",
  });
  await row.getByRole("button", { name: "Remove access" }).click();
  await expect(grant).toBeVisible();
  await expect(row).not.toContainText("Weekly review");
  await row.getByRole("button", { name: "Revoke" }).click();
  await row.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(row).toContainText("Revoked");
});
