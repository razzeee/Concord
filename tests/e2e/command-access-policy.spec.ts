import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const scenario of ["destination", "secret", "execution"] as const)
  test(
    scenario === "execution"
      ? "execution admission signs only the reviewed destination for its command and operation"
      : `a separate reviewer approves one ${scenario} for the displayed command only`,
    async ({ page, browser, baseURL }) => {
      const kind = scenario === "execution" ? "destination" : scenario;
      const workspace = process.env.COMMAND_DESTINATION_WORKSPACE;
      test.skip(
        !workspace,
        "Requires an owner, a separate reviewer and a command-analysis worker",
      );
      const port = Number(process.env.COMMAND_SCOPE_RUNNER_PORT);
      test.skip(
        scenario === "execution" &&
          (!port ||
            !process.env.RUNNER_SIGNING_KEY ||
            !process.env.RUNNER_VERIFICATION_TOKEN ||
            !process.env.INTERNAL_API_URL ||
            !process.env.DATABASE_URL ||
            process.env.COMMAND_SCOPE_DATABASE !== process.env.DATABASE_URL ||
            process.env.RUNNER_URL !== `http://127.0.0.1:${port}`),
        "Requires a disposable database and worker pointed at the test runner",
      );
      const root = `/api/workspaces/${workspace}`;
      const headers = { origin: new URL(baseURL!).origin };
      const destination = "https://packages.example.org";
      const secretName = "PACKAGE_READ_TOKEN";
      const isSecret = kind === "secret";
      const value = isSecret ? secretName : destination;
      const scopeTitle = isSecret
        ? "Secret approval scope"
        : "Destination approval scope";
      const canary = process.env.COMMAND_SECRET_TEST_CANARY;
      test.skip(
        isSecret && !canary,
        "Requires synthetic secret material in the service environment",
      );
      const password = process.env.COMMAND_ACCESS_PASSWORD!;
      expect(
        (
          await page.request.post("/api/auth/login", {
            headers,
            data: { email: process.env.COMMAND_ACCESS_OWNER, password },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.put(`${root}/command-access-policy`, {
            headers,
            data: { destinations: [destination], secretNames: [secretName] },
          })
        ).ok(),
      ).toBe(true);
      const started = await page.request.post(`${root}/analysis-sessions`, {
        headers,
        data: {
          origin: { kind: "task", taskId: `review-${kind}` },
          instruction: "Prepare the command for review",
          capabilities: ["core"],
        },
      });
      expect(started.ok()).toBe(true);
      const { session } = await started.json();
      const path = `/workspaces/${workspace}/sessions/${session.id}`;
      await page.goto(path);
      if (isSecret) await page.getByLabel("Access type").selectOption("secret");
      await page
        .getByLabel(
          isSecret ? "Secret name (never its value)" : "Requested HTTPS origin",
        )
        .fill(value);
      await page
        .getByRole("button", { name: `Request ${kind} access` })
        .click();
      await expect(
        page.getByRole("region", { name: scopeTitle }),
      ).toContainText(value);
      const detail = `${root}/analysis-sessions/${session.id}`;
      const [command] = (await (await page.request.get(detail)).json())
        .commands;
      const approve = `${detail}/commands/${command.id}/approve`;
      const approval = {
        expectedDigest: command.digest,
        ...(isSecret
          ? { expectedSecretName: secretName }
          : { expectedDestination: destination }),
      };
      expect(
        (
          await page.request.post(approve, { headers, data: approval })
        ).status(),
      ).toBe(409);
      const reviewer = await browser.newContext({
        baseURL,
        viewport: page.viewportSize()!,
      });
      try {
        expect(
          (
            await reviewer.request.post("/api/auth/login", {
              headers,
              data: { email: process.env.COMMAND_ACCESS_REVIEWER, password },
            })
          ).ok(),
        ).toBe(true);
        const view = await reviewer.newPage();
        await view.goto(path);
        const scope = view.getByRole("region", { name: scopeTitle });
        for (const field of [
          value,
          session.id,
          command.requestedByUserId,
          command.decision.expiresAt,
          "One use for this command only",
        ])
          await expect(scope).toContainText(field);
        if (isSecret) expect(await view.content()).not.toContain(canary!);
        const argv = [
          command.request.command.executable,
          ...command.request.command.arguments,
        ];
        await expect(
          view.locator('[aria-label="Command receipt"] pre').first(),
        ).toHaveText(JSON.stringify(argv, null, 2));
        expect(
          (
            await reviewer.request.post(approve, {
              headers,
              data: { expectedDigest: command.digest },
            })
          ).status(),
        ).toBe(409);
        const response = view.waitForResponse(
          (r) => r.url().endsWith(approve) && r.request().method() === "POST",
        );
        await view.getByRole("button", { name: "Approve command" }).click();
        const recorded = await response;
        expect(recorded.ok()).toBe(true);
        expect(recorded.request().postDataJSON()).toMatchObject(approval);
        const { review } = await recorded.json();
        expect(review.reviewerUserId).not.toBe(command.requestedByUserId);
        expect(
          (
            await reviewer.request.post(approve, { headers, data: approval })
          ).status(),
        ).toBe(409);
        await view.reload();
        await expect(
          view.getByRole("region", { name: scopeTitle }),
        ).toContainText(value);
        await expect(
          view
            .getByText(`approved by ${review.reviewerUserId}`, { exact: false })
            .first(),
        ).toBeVisible();
        const saved = await (await reviewer.request.get(detail)).json();
        if (isSecret) {
          expect(JSON.stringify(saved)).not.toContain(canary!);
          expect(JSON.stringify(await recorded.json())).not.toContain(canary!);
          expect(await view.content()).not.toContain(canary!);
        }
        const [retained] = saved.commands;
        expect(
          retained.audit.filter(
            (event: { action: string }) =>
              event.action === "command.review_approved",
          ),
        ).toEqual([
          expect.objectContaining({
            actorId: review.reviewerUserId,
            metadata: expect.objectContaining({
              ...(isSecret ? { secretName } : { destination }),
              commandDigest: command.digest,
            }),
          }),
        ]);
        if (scenario === "execution") {
          const root = await mkdtemp(join(tmpdir(), "concord-scoped-command-"));
          const req = createRequire(
            `${process.cwd()}/apps/worker/package.json`,
          );
          const { Pool } = req("pg");
          const { commandBodyDigest, signCommandRequest } = req(
            "@concord/commands/protocol",
          );
          const { commandExecutionRequestSchema, commandObjectPrefix } =
            req("@concord/contracts");
          const { createRunnerApp } = await import(
            `${process.cwd()}/apps/runner/dist/app.js`
          );
          const db = new Pool({ connectionString: process.env.DATABASE_URL });
          let runtimeCalls = 0;
          const unexpected = async () => {
            runtimeCalls++;
            throw new Error("unexpected command runtime call");
          };
          const key = { keyId: "v1", key: process.env.RUNNER_SIGNING_KEY! };
          const app = await createRunnerApp({
            checkoutRoot: root,
            token: process.env.RUNNER_TOKEN!,
            logger: false,
            commands: {
              signingKeys: { v1: key.key },
              verifyDecision: unexpected,
              runtime: {
                available: async () => true,
                recover: unexpected,
                execute: unexpected,
                reconcile: unexpected,
                fenceStart: unexpected,
                cancel: unexpected,
              },
            },
          });
          try {
            await app.listen({ host: "127.0.0.1", port });
            await expect
              .poll(
                async () =>
                  (await (await reviewer.request.get(detail)).json())
                    .commands[0].status,
                { timeout: 30_000 },
              )
              .toBe("running");
            await view.reload();
            const [running] = (
              await (await reviewer.request.get(detail)).json()
            ).commands;
            const {
              rows: [execution],
            } = await db.query(
              "select operation_id, signed_body_digest from command_executions where id=$1",
              [running.execution.id],
            );
            const envelope = commandExecutionRequestSchema.parse({
              version: "command-execution-v1",
              requestOperationId: execution.operation_id,
              executionOperationId: execution.operation_id,
              executionId: running.execution.id,
              command: command.request,
              commandDigest: command.digest,
              policyDecisionId: command.decision.id,
              policy: command.decision.policy,
              reviewId: review.id,
              objectPrefix: commandObjectPrefix(
                workspace,
                session.id,
                command.id,
                running.execution.id,
              ),
              destinationGrant: {
                origin: destination,
                commandDigest: command.digest,
                reviewId: review.id,
                operationId: execution.operation_id,
                expiresAt: command.decision.expiresAt,
              },
            });
            expect(commandBodyDigest(JSON.stringify(envelope))).toBe(
              execution.signed_body_digest,
            );
            const verify = (digest: string) =>
              fetch(
                new URL(
                  `/api/internal/command-policy-decisions/${command.decision.id}/verify`,
                  process.env.INTERNAL_API_URL,
                ),
                {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${process.env.RUNNER_VERIFICATION_TOKEN}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    operationId: execution.operation_id,
                    signedBodyDigest: digest,
                  }),
                },
              );
            expect((await verify(execution.signed_body_digest)).status).toBe(
              200,
            );
            const changed = {
              ...envelope,
              destinationGrant: {
                ...envelope.destinationGrant,
                origin: "https://other.example.org",
              },
            };
            expect(
              (await verify(commandBodyDigest(JSON.stringify(changed)))).status,
            ).toBe(403);
            const route = "/commands/executions",
              body = JSON.stringify({
                ...envelope,
                destinationGrant: {
                  ...envelope.destinationGrant,
                  reviewId: crypto.randomUUID(),
                },
              });
            const refused = await fetch(
              new URL(route, process.env.RUNNER_URL),
              {
                method: "POST",
                body,
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${process.env.RUNNER_TOKEN}`,
                  ...signCommandRequest(
                    { ...envelope, route, method: "POST", body },
                    key,
                  ),
                },
              },
            );
            expect(refused.status).toBe(400);
            expect(await refused.json()).toMatchObject({
              error: { code: "invalid_request" },
            });
            expect(runtimeCalls).toBe(0);
          } finally {
            await app.close();
            await db.end();
            await rm(root, { recursive: true, force: true });
          }
        }
      } finally {
        await reviewer.close();
      }
    },
  );

test("an owner configures and clears a workspace command access policy", async ({
  page,
  request,
}) => {
  const workspace = process.env.COMMAND_ACCESS_WORKSPACE;
  test.skip(
    !workspace,
    "Requires an owner, a viewer and a workspace with an empty command policy",
  );
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.COMMAND_ACCESS_OWNER!);
  await page.getByLabel("Password").fill(process.env.COMMAND_ACCESS_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await page.goto(`/workspaces/${workspace}/settings`);
  const destinations = page.getByLabel("HTTPS origins (one per line)");
  const secrets = page.getByLabel("Secret names (one per line, never values)");
  const endpoint = `/api/workspaces/${workspace}/command-access-policy`;
  const save = async () => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith(endpoint) && r.request().method() === "PUT",
    );
    await page
      .getByRole("button", { name: "Save command access policy" })
      .click();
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
  const invalid = await page.request.put(endpoint, {
    headers,
    data: { destinations: ["https://*.example.org"], secretNames: [] },
  });
  expect(invalid.status()).toBe(400);
  const viewer = await request.post("/api/auth/login", {
    headers,
    data: {
      email: process.env.COMMAND_ACCESS_VIEWER,
      password: process.env.COMMAND_ACCESS_PASSWORD,
    },
  });
  expect(viewer.ok()).toBe(true);
  expect((await request.get(endpoint)).status()).toBe(403);
  expect(
    (
      await request.put(endpoint, {
        headers,
        data: { destinations: [], secretNames: [] },
      })
    ).status(),
  ).toBe(403);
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
