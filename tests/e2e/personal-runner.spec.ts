import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openAccountSettings } from "./account-menu";

test("confirm a Linux CLI Runner and revoke its live connection", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(process.platform !== "linux");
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
  await page.goto("/");
  await openAccountSettings(page);
  await page.getByRole("link", { name: "Runners", exact: true }).click();
  await expect(page).toHaveURL(/\/-\/settings\/runners$/);
  await page.reload();
  const section = page.getByRole("region", { name: "Personal runners" });
  await expect(section).toContainText(
    `node scripts/personal-runner.mjs pair '${baseURL}'`,
  );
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
