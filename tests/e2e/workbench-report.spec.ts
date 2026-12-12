import { expect, test } from "@playwright/test";
import {
  reportFrame,
  reportPolicy,
} from "../../apps/api/src/workbench-reports";

test("report controls run in isolation and report content stays text", async ({
  page,
}) => {
  const summary = '<img src="/private" onerror="parent.document.title=1">';
  const report = reportFrame({
    version: 1,
    authorId: crypto.randomUUID(),
    threadId: crypto.randomUUID(),
    title: "Build results",
    summary,
    sections: [
      {
        heading: "Jobs",
        text: "Two jobs",
        columns: ["Name"],
        rows: [["Unit"], ["Integration"]],
      },
    ],
  });
  await page.route("https://concord.test/report", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { "Content-Security-Policy": reportPolicy },
      body: report,
    }),
  );
  await page.goto("https://concord.test/report");
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText(summary)).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(0);
  expect(await frame.locator("main").evaluate(() => window.origin)).toBe(
    "null",
  );
  expect(
    await page
      .locator("iframe")
      .evaluate((element) => element.contentDocument === null),
  ).toBe(true);
  await frame.getByRole("searchbox").fill("Unit");
  await expect(frame.getByRole("cell", { name: "Unit" })).toBeVisible();
  await expect(frame.getByRole("cell", { name: "Integration" })).toBeHidden();
});
