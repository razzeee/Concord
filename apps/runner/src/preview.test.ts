import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewFrames, runnerPreviewSchema } from "@concord/contracts";
import { expect, test, vi } from "vitest";
import { createRunnerApp } from "./app.js";

test.skipIf(process.env.TEST_GUEST_INTEGRATIONS !== "1")(
  "disconnect destroys a pinned preview and a new capture gets a fresh browser",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "preview-"));
    const token = randomUUID();
    const app = await createRunnerApp({
      checkoutRoot: root,
      token,
      logger: false,
    });
    const url = await app.listen({ port: 0 });
    const archive = execFileSync(
      "git",
      [
        "archive",
        "--format=tar.gz",
        "HEAD",
        "draft-preview.html",
        "draft-preview.mjs",
      ],
      { cwd: join(import.meta.dirname, "../../../tests/isolation") },
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
    const slot = join(root, "preview-slot");
    const post = (path: string, body: object, signal?: AbortSignal) =>
      fetch(url + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: signal ?? null,
      });
    try {
      const ids = new Set<string>();
      const capture = {
        base: archive.toString("base64"),
        worktree: archive.toString("base64"),
        reviewDiffChecksum: createHash("sha256")
          .update("(no diff)")
          .digest("hex"),
      };
      vi.stubEnv("CONCORD_WORKBENCH_GUEST_SHA256", "0".repeat(128));
      expect((await post("/preview", capture)).status).toBe(503);
      vi.unstubAllEnvs();
      for (const reason of ["disconnect", "expiry", "limit"]) {
        const controller = new AbortController();
        const response = await post("/preview", capture, controller.signal);
        expect(response.status, reason).toBe(200);
        let accepted = 0;
        for await (const line of previewFrames(response)) {
          const frame = runnerPreviewSchema.parse(line);
          expect(frame.screenshot).toMatch(/^iVBOR/);
          expect(frame.title).toBe("Contributor drafts");
          ids.add(frame.id);
          const reload = async () =>
            (await post("/preview/step", { id: frame.id, action: "reload" }))
              .status;
          if (reason === "expiry") {
            vi.setSystemTime(new Date(frame.expiresAt));
            expect(await reload()).toBe(410);
            vi.useRealTimers();
          } else if (reason === "limit") {
            expect(frame.remaining).toBe(60 - accepted);
            if (accepted < 60) {
              expect(await reload()).toBe(204);
              accepted++;
              continue;
            }
            expect(await reload()).toBe(410);
          } else {
            expect(await reload()).toBe(204);
            controller.abort();
          }
          await expect
            .poll(() => readdir(slot), { timeout: 10000 })
            .toEqual([]);
          expect(await reload()).toBe(410);
          break;
        }
        if (reason === "limit") expect(accepted).toBe(60);
      }
      expect(ids.size).toBe(3);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await app.close();
      await rm(root, { force: true, recursive: true });
    }
  },
  120000,
);
