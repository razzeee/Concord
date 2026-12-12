import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { promisify } from "node:util";
import type { FastifyReply } from "fastify";
import {
  commitShaSchema,
  previewFrames,
  type PreviewStep,
  runnerPreviewSchema,
} from "@concord/contracts";
import { captureWorktreeArchive } from "./interactive-workbench.js";

const git = promisify(execFile);
const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");

type PreviewOwner = { actorId: string; threadId: string };
type PreviewSession = PreviewOwner & {
  check: () => Promise<void>;
  stop: () => void;
  signal: AbortSignal;
};

function runner(path: string, input: object, signal: AbortSignal) {
  const token = process.env.RUNNER_TOKEN;
  if (!token) throw Error("preview_unavailable");
  return fetch(
    new URL(path, process.env.RUNNER_URL ?? "http://127.0.0.1:4102"),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
      redirect: "error",
      signal,
    },
  );
}

export function workbenchPreviews() {
  const sessions = new Map<string, PreviewSession>();
  return {
    async step(owner: PreviewOwner, step: PreviewStep) {
      const session = sessions.get(step.id);
      if (
        !session ||
        session.actorId !== owner.actorId ||
        session.threadId !== owner.threadId
      )
        return false;
      try {
        await session.check();
        const result = await runner("/preview/step", step, session.signal);
        if (result.status !== 204) session.stop();
        return result.status === 204;
      } catch {
        session.stop();
        return false;
      }
    },
    async open(
      reply: FastifyReply,
      owner: PreviewOwner,
      cwd: string,
      authorize: () => Promise<void>,
      opened: (pin: {
        id: string;
        capture: string;
        revision: string;
        expiresAt: string;
      }) => Promise<void>,
    ) {
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(310000),
      ]);
      const stop = () => controller.abort();
      reply.raw.once("close", stop);
      if (reply.raw.destroyed) stop();
      let id: string | undefined;
      let heartbeat: NodeJS.Timeout | undefined;
      const head = async () =>
        commitShaSchema.parse(
          (
            await git("git", ["rev-parse", "HEAD"], { cwd, timeout: 5000 })
          ).stdout.trim(),
        );
      try {
        await authorize();
        signal.throwIfAborted();
        watch(cwd, { recursive: true, signal }, stop).once("error", stop);
        const revision = await head();
        const ignored = await git(
          "git",
          [
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
          ],
          { cwd, timeout: 5000 },
        );
        if (ignored.stdout) throw Error("ignored_preview_files");
        const frozen = await captureWorktreeArchive(cwd, revision);
        const capture = digest(frozen.worktree);
        const check = async () => {
          signal.throwIfAborted();
          if (revision !== (await head()))
            throw Error("preview_revision_changed");
          await authorize();
          signal.throwIfAborted();
        };
        await check();
        const response = await runner(
          "/preview",
          {
            base: frozen.base.toString("base64"),
            worktree: frozen.worktree.toString("base64"),
            reviewDiffChecksum: digest(frozen.reviewDiff),
          },
          signal,
        );
        async function monitor() {
          try {
            await check();
            reply.raw.write("\n");
            heartbeat = setTimeout(monitor, 3000);
          } catch {
            stop();
          }
        }
        for await (const line of previewFrames(response)) {
          const frame = runnerPreviewSchema.parse(line);
          await check();
          if (!id) {
            id = frame.id;
            await opened({ id, capture, revision, expiresAt: frame.expiresAt });
            signal.throwIfAborted();
            sessions.set(id, { ...owner, stop, signal, check });
            reply.hijack();
            reply.raw.writeHead(200, {
              "content-type": "application/x-ndjson",
              "cache-control": "no-store",
              "X-Accel-Buffering": "no",
            });
            heartbeat = setTimeout(monitor, 3000);
          }
          if (id !== frame.id || Date.parse(frame.expiresAt) <= Date.now())
            break;
          reply.raw.write(
            JSON.stringify({ ...frame, capture, revision }) + "\n",
          );
        }
      } catch {
        return reply.raw.headersSent ? id : undefined;
      } finally {
        stop();
        clearTimeout(heartbeat);
        if (id) sessions.delete(id);
        if (reply.raw.headersSent) reply.raw.end();
      }
      return id;
    },
  };
}
