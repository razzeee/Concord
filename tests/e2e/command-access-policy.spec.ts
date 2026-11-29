import { expect, test } from "@playwright/test";

for (const kind of ["destination", "secret"] as const) test(`a separate reviewer approves one ${kind} for the displayed command only`, async ({ page, browser, baseURL }) => {
  const workspace = process.env.COMMAND_DESTINATION_WORKSPACE;
  test.skip(!workspace, "Requires an owner, a separate reviewer and a command-analysis worker");
  const root = `/api/workspaces/${workspace}`;
  const headers = { origin: new URL(baseURL!).origin };
  const destination = "https://packages.example.org";
  const secretName = "PACKAGE_READ_TOKEN";
  const isSecret = kind === "secret";
  const value = isSecret ? secretName : destination;
  const scopeTitle = isSecret ? "Secret approval scope" : "Destination approval scope";
  const canary = process.env.COMMAND_SECRET_TEST_CANARY;
  test.skip(isSecret && !canary, "Requires synthetic secret material in the service environment");
  const password = process.env.COMMAND_ACCESS_PASSWORD!;
  expect((await page.request.post("/api/auth/login", { headers, data: { email: process.env.COMMAND_ACCESS_OWNER, password } })).ok()).toBe(true);
  expect((await page.request.put(`${root}/command-access-policy`, { headers, data: { destinations: [destination], secretNames: [secretName] } })).ok()).toBe(true);
  const started = await page.request.post(`${root}/analysis-sessions`, { headers, data: {
    origin: { kind: "task", taskId: `review-${kind}` }, instruction: "Prepare the command for review", capabilities: ["core"],
  } });
  expect(started.ok()).toBe(true);
  const { session } = await started.json();
  const path = `/workspaces/${workspace}/sessions/${session.id}`;
  await page.goto(path);
  if (isSecret) await page.getByLabel("Access type").selectOption("secret");
  await page.getByLabel(isSecret ? "Secret name (never its value)" : "Requested HTTPS origin").fill(value);
  await page.getByRole("button", { name: `Request ${kind} access` }).click();
  await expect(page.getByRole("region", { name: scopeTitle })).toContainText(value);
  const detail = `${root}/analysis-sessions/${session.id}`;
  const [command] = (await (await page.request.get(detail)).json()).commands;
  const approve = `${detail}/commands/${command.id}/approve`;
  const approval = { expectedDigest: command.digest, ...(isSecret ? { expectedSecretName: secretName } : { expectedDestination: destination }) };
  expect((await page.request.post(approve, { headers, data: approval })).status()).toBe(409);
  const reviewer = await browser.newContext({ baseURL, viewport: page.viewportSize()! });
  try {
    expect((await reviewer.request.post("/api/auth/login", { headers, data: { email: process.env.COMMAND_ACCESS_REVIEWER, password } })).ok()).toBe(true);
    const view = await reviewer.newPage();
    await view.goto(path);
    const scope = view.getByRole("region", { name: scopeTitle });
    for (const field of [value, session.id, command.requestedByUserId, command.decision.expiresAt, "One use for this command only"])
      await expect(scope).toContainText(field);
    if (isSecret) expect(await view.content()).not.toContain(canary!);
    const argv = [command.request.command.executable, ...command.request.command.arguments];
    await expect(view.locator('[aria-label="Command receipt"] pre').first()).toHaveText(JSON.stringify(argv, null, 2));
    expect((await reviewer.request.post(approve, { headers, data: { expectedDigest: command.digest } })).status()).toBe(409);
    const response = view.waitForResponse(r => r.url().endsWith(approve) && r.request().method() === "POST");
    await view.getByRole("button", { name: "Approve command" }).click();
    const recorded = await response;
    expect(recorded.ok()).toBe(true);
    expect(recorded.request().postDataJSON()).toMatchObject(approval);
    const { review } = await recorded.json();
    expect(review.reviewerUserId).not.toBe(command.requestedByUserId);
    expect((await reviewer.request.post(approve, { headers, data: approval })).status()).toBe(409);
    await view.reload();
    await expect(view.getByRole("region", { name: scopeTitle })).toContainText(value);
    await expect(view.getByText(`approved by ${review.reviewerUserId}`, { exact: false }).first()).toBeVisible();
    const saved = await (await reviewer.request.get(detail)).json();
    if (isSecret) {
      expect(JSON.stringify(saved)).not.toContain(canary!);
      expect(JSON.stringify(await recorded.json())).not.toContain(canary!);
      expect(await view.content()).not.toContain(canary!);
    }
    const [retained] = saved.commands;
    expect(retained.audit.filter((event: { action: string }) => event.action === "command.review_approved")).toEqual([
      expect.objectContaining({ actorId: review.reviewerUserId, metadata: expect.objectContaining({ ...(isSecret ? { secretName } : { destination }), commandDigest: command.digest }) }),
    ]);
  } finally {
    await reviewer.close();
  }
});

test("an owner configures and clears a workspace command access policy", async ({ page, request }) => {
  const workspace = process.env.COMMAND_ACCESS_WORKSPACE;
  test.skip(!workspace, "Requires an owner, a viewer and a workspace with an empty command policy");
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.COMMAND_ACCESS_OWNER!);
  await page.getByLabel("Password").fill(process.env.COMMAND_ACCESS_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/workspaces/${workspace}/repositories`);
  const destinations = page.getByLabel("HTTPS origins (one per line)");
  const secrets = page.getByLabel("Secret names (one per line, never values)");
  const endpoint = `/api/workspaces/${workspace}/command-access-policy`;
  const save = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Save command access policy" }).click();
    expect((await response).status()).toBe(200);
  };
  await expect(destinations).toHaveValue("");
  await expect(secrets).toHaveValue("");
  await destinations.fill("https://packages.example.org");
  await secrets.fill("PACKAGE_READ_TOKEN");
  await save();
  await page.reload();
  await expect(destinations).toHaveValue("https://packages.example.org");
  await expect(secrets).toHaveValue("PACKAGE_READ_TOKEN");

  const headers = { origin: new URL(page.url()).origin };
  const invalid = await page.request.put(endpoint, { headers, data: { destinations: ["https://*.example.org"], secretNames: [] } });
  expect(invalid.status()).toBe(400);
  const viewer = await request.post("/api/auth/login", { headers, data: {
    email: process.env.COMMAND_ACCESS_VIEWER, password: process.env.COMMAND_ACCESS_PASSWORD,
  } });
  expect(viewer.ok()).toBe(true);
  expect((await request.get(endpoint)).status()).toBe(403);
  expect((await request.put(endpoint, { headers, data: { destinations: [], secretNames: [] } })).status()).toBe(403);
  await page.reload();
  await expect(destinations).toHaveValue("https://packages.example.org");
  await expect(secrets).toHaveValue("PACKAGE_READ_TOKEN");
  await destinations.fill("");
  await secrets.fill("");
  await save();
  await page.reload();
  await expect(destinations).toHaveValue("");
  await expect(secrets).toHaveValue("");
});
