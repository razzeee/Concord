import { expect, test } from "@playwright/test";

test.use({ trace: "off", video: "off" });

test("the approved command sees the reviewed edit after the author changes it again", async ({
  browser,
  page,
  baseURL,
}) => {
  const env = process.env;
  const workspace = env.WORKBENCH_DISPOSABLE_WORKSPACE;
  test.skip(
    !workspace,
    "Requires a disposable indexed workspace, two accounts and an installed Workbench runner",
  );
  test.setTimeout(180_000);
  const origin = new URL(baseURL!).origin;
  const headers = { origin };
  const reviewer = await browser.newContext({ baseURL });
  try {
    for (const [client, email, password] of [
      [page.request, env.WORKBENCH_AUTHOR_EMAIL, env.WORKBENCH_AUTHOR_PASSWORD],
      [
        reviewer.request,
        env.WORKBENCH_REVIEWER_EMAIL,
        env.WORKBENCH_REVIEWER_PASSWORD,
      ],
    ] as const) {
      await expect(
        await client.post("/api/auth/login", {
          headers,
          data: { email, password },
        }),
      ).toBeOK();
    }

    const threads = `/api/workspaces/${workspace}/workbench/threads`;
    const script =
      "const fs=require('fs');const s=fs.readFileSync('note.txt','utf8');fs.writeFileSync('result.txt',s);process.stdout.write(s)";
    const response = await page.request.post(threads, {
      headers,
      data: {
        agentProfileId: env.WORKBENCH_AGENT_PROFILE,
        prompt: `Write "reviewed" and a newline to note.txt, then call request_command with executable node, arguments ${JSON.stringify(["-e", script])} and workingDirectory ".". Stop after the request.`,
      },
    });
    await expect(response).toBeOK();
    const thread = `${threads}/${(await response.json()).id}`;
    const snapshot = async () => {
      const response = await page.request.get(thread);
      await expect(response).toBeOK();
      return response.json();
    };
    await expect
      .poll(async () => (await snapshot()).commands[0]?.status, {
        timeout: 60_000,
      })
      .toBe("waiting_for_approval");
    const { request } = (await snapshot()).commands[0];
    expect(request.command).toEqual({
      executable: "node",
      arguments: ["-e", script],
      workingDirectory: ".",
    });
    await expect(
      await page.request.post(`${thread}/messages`, {
        headers,
        data: {
          mode: "follow-up",
          content:
            'Replace note.txt with "later" and a newline. Do not request another command.',
        },
      }),
    ).toBeOK();
    await expect
      .poll(async () => (await snapshot()).diff.diff, { timeout: 60_000 })
      .toContain("+later");

    const reviewPage = await reviewer.newPage();
    await reviewPage.goto(
      `/workspaces/${workspace}/sessions/${request.analysisSessionId}`,
    );
    await expect(reviewPage.getByLabel("Frozen diff")).toContainText(
      "+reviewed",
    );
    await expect(reviewPage.getByLabel("Frozen diff")).not.toContainText(
      "+later",
    );
    await reviewPage.getByRole("button", { name: "Approve command" }).click();
    await expect
      .poll(
        async () => (await snapshot()).commands[0].execution?.result?.exitCode,
        { timeout: 60_000 },
      )
      .toBe(0);
    await reviewPage.reload();
    await expect(
      reviewPage.getByText("reviewed", { exact: true }),
    ).toBeVisible();
    await expect(reviewPage.getByText(/Exit code: 0;/)).toBeVisible();
    await reviewPage.getByText("Changed files (1)", { exact: true }).click();
    await expect(
      reviewPage.getByText("added: result.txt", { exact: true }),
    ).toBeVisible();
    const { commands, diff } = await snapshot();
    expect(commands[0].execution.result.changedFiles.files).toEqual([
      { path: "result.txt", change: "added" },
    ]);
    expect(diff.diff).toContain("+later");
    expect(diff.diff).not.toContain("result.txt");
  } finally {
    await reviewer.close();
  }
});
