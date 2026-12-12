import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openCommandGuest } from "@concord/agents/command-guest";
import {
  previewCaptureSchema,
  previewFrameSchema,
  previewStepSchema,
} from "@concord/contracts";
import { withCommandLock } from "./command-source-lock.js";

export function registerPreview(app: FastifyInstance, root: string) {
  const slot = join(root, "preview-slot");
  let active:
    | { id: string; step: (line: string) => number; stop: () => void }
    | undefined;
  app.addHook("preClose", async () => active?.stop());
  app.post("/preview/step", async (request, reply) => {
    const step = previewStepSchema.parse(request.body);
    if (active?.id !== step.id) return reply.code(410).send();
    return reply.code(active.step(JSON.stringify(step))).send();
  });
  app.post(
    "/preview",
    { bodyLimit: 56 * 1024 ** 2 },
    async (request, reply) => {
      const directory = process.env.CONCORD_WORKBENCH_GUEST_DIR;
      const digest = process.env.CONCORD_WORKBENCH_GUEST_SHA256;
      if (
        !directory ||
        !digest ||
        !/^[a-f0-9]{128}$/.test(digest) ||
        process.platform !== "linux" ||
        !process.getuid?.()
      )
        return reply.code(503).send();
      const capture = previewCaptureSchema.parse(request.body);
      const controller = new AbortController();
      const stop = () => controller.abort();
      reply.raw.once("close", stop);
      if (reply.raw.destroyed) stop();
      const expiresAt = new Date(Date.now() + 300000).toISOString();
      const deadline = setTimeout(stop, 300000);
      let watchdog = setTimeout(stop, 60000);
      const id = randomUUID();
      try {
        await withCommandLock(
          root,
          "preview-slot",
          async (lease) => {
            controller.signal.throwIfAborted();
            await rm(slot, { recursive: true, force: true });
            await mkdir(slot, { mode: 0o700 });
            const guest = await openCommandGuest(
              slot,
              { directory, digest },
              {
                base: Buffer.from(capture.base, "base64"),
                worktree: Buffer.from(capture.worktree, "base64"),
                reviewDiffChecksum: capture.reviewDiffChecksum,
              },
              controller.signal,
              lease.fd,
            );
            try {
              const script = await readFile(
                new URL("../browser-qa/explore.mjs", import.meta.url),
                "utf8",
              );
              let remaining = 60;
              let pending = true;
              let buffer = "";
              const decoder = new TextDecoder();
              const browser = await guest.openPreview(script, (bytes) => {
                if (!pending || controller.signal.aborted) return stop();
                buffer += decoder.decode(bytes, { stream: true });
                if (buffer.length > 11 * 1024 ** 2) return stop();
                if (!buffer.endsWith("\n")) return;
                try {
                  const frame = previewFrameSchema.parse(JSON.parse(buffer));
                  buffer = "";
                  clearTimeout(watchdog);
                  pending = false;
                  if (!reply.raw.headersSent) {
                    reply.hijack();
                    reply.raw.writeHead(200, {
                      "content-type": "application/x-ndjson",
                      "cache-control": "no-store",
                    });
                  }
                  reply.raw.write(
                    JSON.stringify({ ...frame, id, expiresAt, remaining }) +
                      "\n",
                  );
                } catch {
                  stop();
                }
              });
              active = {
                id,
                stop,
                step(line) {
                  if (
                    controller.signal.aborted ||
                    !remaining ||
                    Date.now() >= Date.parse(expiresAt)
                  ) {
                    stop();
                    return 410;
                  }
                  if (pending || reply.raw.writableNeedDrain) return 409;
                  remaining--;
                  pending = true;
                  watchdog = setTimeout(stop, 15000);
                  browser.write(line + "\n");
                  return 204;
                },
              };
              await browser.exited;
            } finally {
              active = undefined;
              await guest.close();
            }
          },
          100,
        );
      } catch {
        stop();
      } finally {
        clearTimeout(deadline);
        clearTimeout(watchdog);
      }
      if (reply.raw.headersSent) reply.raw.end();
      else return reply.code(503).send();
    },
  );
}
