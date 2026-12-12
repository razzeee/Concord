import crypto from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  mkdir,
  opendir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import {
  readInteractiveSubmissionId,
  attachmentDataName,
  claimedDir,
  type WorkbenchSubmittedFile,
} from "@concord/agents/interactive";
import { tryThreadMaintenance } from "./workbench-thread-lock.js";
import { z } from "zod";
import {
  inferSafeWorkbenchFileExtension,
  sanitizeWorkbenchAttachmentMimeType,
  sanitizeWorkbenchAttachmentName,
  WORKBENCH_MAX_FILE_BYTES,
  workbenchAttachmentIdSchema,
  workbenchUploadedAttachmentSchema,
  type WorkbenchUploadedAttachment,
} from "@concord/contracts";

const PART_TTL_MS = 60 * 60 * 1000;
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

const UNSAFE_DOWNLOAD_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/xml",
  "application/xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
]);

export class WorkbenchAttachmentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkbenchAttachmentError";
  }
}

const storedAttachmentMetaSchema = workbenchUploadedAttachmentSchema.extend({
  reportOwner: z.uuid().optional(),
  privateReport: z.boolean().optional(),
  sharingVersion: z.int().nonnegative().optional(),
  createdAt: z.string(),
  source: z
    .object({
      threadId: z.uuid(),
      attachmentId: workbenchAttachmentIdSchema,
      actorId: z.uuid(),
    })
    .optional(),
});

type StoredAttachmentMeta = z.infer<typeof storedAttachmentMetaSchema>;

function requireAttachmentName(attachmentId: string): string {
  const name = attachmentDataName(attachmentId);
  if (!name) {
    throw new WorkbenchAttachmentError(
      400,
      "invalid_attachment_id",
      "Invalid attachment ID",
    );
  }
  return name;
}

function pendingDir(storagePath: string): string {
  return join(storagePath, "attachments", "pending");
}

function reservationParts(name: string) {
  const [id, meta, json, actorId, requestId, ...rest] = name.split(".");
  if (
    meta !== "meta" ||
    json !== "json" ||
    !actorId ||
    !requestId ||
    rest.length ||
    !workbenchAttachmentIdSchema.safeParse(id).success
  )
    return null;
  return { id: id!, actorId, requestId };
}

function reservationDir(storagePath: string) {
  return join(storagePath, "attachments", "reserved");
}

async function sweepExpiredReservations(storagePath: string, nowMs: number) {
  const dir = reservationDir(storagePath);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  let checked = 0;
  for await (const entry of await opendir(dir)) {
    const parts = reservationParts(entry.name);
    if (!parts || !entry.isFile()) continue;
    const marker = join(dir, entry.name);
    const meta = await readAttachmentMeta(marker);
    if (!meta || !(Date.parse(meta.createdAt) + PENDING_TTL_MS <= nowMs))
      continue;
    if (
      await readInteractiveSubmissionId(
        storagePath,
        parts.actorId,
        parts.requestId,
      )
    ) {
      await rename(
        marker,
        attachmentMetaPath(claimedDir(storagePath), parts.id),
      );
    } else {
      await unlink(attachmentDataPath(claimedDir(storagePath), parts.id)).catch(
        ignoreMissingFile,
      );
      await unlink(attachmentDataPath(pendingDir(storagePath), parts.id)).catch(
        ignoreMissingFile,
      );
      await unlink(marker);
      removed++;
    }
    if (++checked === 64) break;
  }
  return removed;
}

function attachmentDataPath(dir: string, id: string): string {
  return join(dir, requireAttachmentName(id));
}

function attachmentMetaPath(dir: string, id: string): string {
  requireAttachmentName(id);
  return join(dir, `${id}.meta.json`);
}

export async function sweepStalePendingWorkbenchAttachments(
  storagePath: string,
  nowMs = Date.now(),
): Promise<number> {
  const dir = pendingDir(storagePath);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  try {
    const entries = await readdir(dir);
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        const ageMs = nowMs - info.mtimeMs;
        const ttl = entry.endsWith(".part") ? PART_TTL_MS : PENDING_TTL_MS;
        if (ageMs >= ttl) {
          await unlink(fullPath).catch(() => {});
          removed += 1;
        }
      } catch {}
    }
  } catch {}
  return removed;
}

export async function sweepAllStalePendingWorkbenchAttachments(
  worktreeRoot: string,
  nowMs = Date.now(),
  reportError: (error: unknown) => void = () => {},
): Promise<number> {
  if (!existsSync(worktreeRoot)) return 0;
  let removed = 0;
  try {
    const workspaces = await readdir(worktreeRoot, { withFileTypes: true });
    for (const ws of workspaces) {
      if (!ws.isDirectory()) continue;
      const sessionsDir = join(worktreeRoot, ws.name, "sessions");
      if (!existsSync(sessionsDir)) continue;
      const sessions = await readdir(sessionsDir, {
        withFileTypes: true,
      }).catch((error) => {
        reportError(error);
        return [];
      });
      for (const session of sessions) {
        if (!session.isDirectory()) continue;
        const storagePath = join(sessionsDir, session.name);
        try {
          removed += await tryThreadMaintenance(session.name, async () => {
            const pending = await sweepStalePendingWorkbenchAttachments(
              storagePath,
              nowMs,
            );
            const reservations = await sweepExpiredReservations(
              storagePath,
              nowMs,
            ).catch((error) => {
              reportError(error);
              return 0;
            });
            return pending + reservations;
          });
        } catch (error) {
          reportError(error);
        }
      }
    }
  } catch (error) {
    reportError(error);
  }
  return removed;
}

export function startWorkbenchAttachmentSweeper(
  worktreeRoot: string,
  reportError: (error: unknown) => void,
) {
  let running: Promise<void> | undefined;
  function sweep() {
    running ??= sweepAllStalePendingWorkbenchAttachments(
      worktreeRoot,
      Date.now(),
      reportError,
    )
      .then(() => {})
      .finally(() => {
        running = undefined;
      });
    return running;
  }
  void sweep();
  const timer = setInterval(sweep, 60_000).unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}

export async function storePendingWorkbenchAttachment(input: {
  reportOwner?: string;
  source?: StoredAttachmentMeta["source"];
  storagePath: string;
  stream: Readable;
  fileName: string;
  mimeType?: string;
  maxBytes?: number;
}): Promise<WorkbenchUploadedAttachment> {
  const maxBytes = input.maxBytes ?? WORKBENCH_MAX_FILE_BYTES;
  const name = sanitizeWorkbenchAttachmentName(input.fileName);
  const mimeType = sanitizeWorkbenchAttachmentMimeType(input.mimeType);
  const ext = inferSafeWorkbenchFileExtension(name, mimeType);
  const id = `${crypto.randomUUID()}-${ext}`;

  const dir = pendingDir(input.storagePath);
  await mkdir(dir, { recursive: true });

  const partPath = join(dir, `${id}.part`);
  const finalDataPath = join(dir, `${id}.${ext}`);
  const finalMetaPath = join(dir, `${id}.meta.json`);

  let sizeBytes = 0;
  const writer = createWriteStream(partPath, { flags: "wx", mode: 0o600 });

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        input.stream.unpipe?.(writer);
        writer.destroy();
        reject(err);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      writer.on("error", fail);
      writer.on("finish", succeed);

      input.stream.on("error", fail);
      input.stream.on("aborted", () => {
        fail(
          new WorkbenchAttachmentError(
            400,
            "upload_aborted",
            "File upload was aborted",
          ),
        );
      });
      input.stream.on("close", () => {
        if (!settled && !input.stream.readableEnded) {
          fail(
            new WorkbenchAttachmentError(
              400,
              "upload_aborted",
              "File upload was aborted",
            ),
          );
        }
      });
      input.stream.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += buf.byteLength;
        if (sizeBytes > maxBytes) {
          const maxMb = Math.round(maxBytes / (1024 * 1024));
          input.stream.pause();
          fail(
            new WorkbenchAttachmentError(
              400,
              "file_too_large",
              `"${name}" exceeds the ${maxMb} MB file size limit`,
            ),
          );
          return;
        }
        if (!writer.write(buf)) {
          input.stream.pause();
          writer.once("drain", () => {
            if (!settled) input.stream.resume();
          });
        }
      });
      input.stream.on("end", () => {
        if (!settled) writer.end();
      });
    });

    if (sizeBytes === 0) {
      throw new WorkbenchAttachmentError(
        400,
        "empty_file",
        `"${name}" is empty`,
      );
    }

    await rename(partPath, finalDataPath);
    const meta: StoredAttachmentMeta = {
      reportOwner: input.reportOwner,
      source: input.source,
      id,
      name,
      mimeType,
      sizeBytes,
      createdAt: new Date().toISOString(),
    };
    await writeFile(finalMetaPath, JSON.stringify(meta), {
      encoding: "utf8",
      mode: 0o600,
    });

    return { id, name, mimeType, sizeBytes };
  } catch (err) {
    await unlink(partPath).catch(() => {});
    await unlink(finalDataPath).catch(() => {});
    await unlink(finalMetaPath).catch(() => {});
    throw err;
  }
}

export async function deletePendingWorkbenchAttachment(
  storagePath: string,
  attachmentId: string,
): Promise<boolean> {
  const dir = pendingDir(storagePath);
  const dataPath = attachmentDataPath(dir, attachmentId);
  const metaPath = attachmentMetaPath(dir, attachmentId);
  try {
    await unlink(metaPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  await unlink(dataPath).catch(ignoreMissingFile);
  return true;
}

async function readAttachmentMeta(
  metaPath: string,
): Promise<StoredAttachmentMeta | null> {
  try {
    const raw = await readFile(metaPath, "utf8");
    const parsed = storedAttachmentMetaSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function claimPendingWorkbenchAttachments(
  storagePath: string,
  attachmentIds: readonly string[],
  claimKey: string,
  canForward?: (
    source: NonNullable<StoredAttachmentMeta["source"]>,
  ) => Promise<boolean>,
  reportOwner?: string,
): Promise<WorkbenchSubmittedFile[]> {
  if (attachmentIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(attachmentIds));
  const srcDir = pendingDir(storagePath);
  const dstDir = claimedDir(storagePath);

  await mkdir(dstDir, { recursive: true });
  const reservations = reservationDir(storagePath);
  await mkdir(reservations, { recursive: true });
  const reserved: string[] = [];
  const claimed: WorkbenchSubmittedFile[] = [];
  try {
    for (const id of uniqueIds) {
      const srcMeta = attachmentMetaPath(srcDir, id);
      const requestScopedMetaPath = `${attachmentMetaPath(reservations, id)}.${claimKey}`;
      const diskPath = attachmentDataPath(dstDir, id);
      if (!existsSync(requestScopedMetaPath))
        await rename(srcMeta, requestScopedMetaPath);
      reserved.push(id);
      const meta = await readAttachmentMeta(requestScopedMetaPath);
      if (
        !meta ||
        meta.reportOwner !== reportOwner ||
        Date.now() - Date.parse(meta.createdAt) >= PENDING_TTL_MS ||
        (meta.source && !(await canForward?.(meta.source)))
      ) {
        throw new WorkbenchAttachmentError(
          400,
          "attachment_not_found",
          "One or more uploaded files expired or could not be found. Please attach them again.",
        );
      }
      if (!existsSync(diskPath))
        await rename(attachmentDataPath(srcDir, id), diskPath);
      claimed.push({
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes,
        diskPath,
      });
    }
  } catch (err) {
    await rollbackClaimedWorkbenchAttachments(storagePath, reserved, claimKey);
    if ((err as NodeJS.ErrnoException).code === "ENOENT")
      throw new WorkbenchAttachmentError(
        400,
        "attachment_not_found",
        "One or more uploaded files could not be found. Please attach them again.",
      );
    throw err;
  }
  return claimed;
}

export async function rollbackClaimedWorkbenchAttachments(
  storagePath: string,
  claimed: readonly string[],
  claimKey: string,
): Promise<void> {
  if (claimed.length === 0) return;
  const srcDir = claimedDir(storagePath);
  const dstDir = pendingDir(storagePath);
  const reservations = reservationDir(storagePath);
  await mkdir(dstDir, { recursive: true });
  for (const id of claimed) {
    const requestScopedMetaPath = `${attachmentMetaPath(reservations, id)}.${claimKey}`;
    if (!existsSync(requestScopedMetaPath)) continue;
    await rename(
      attachmentDataPath(srcDir, id),
      attachmentDataPath(dstDir, id),
    ).catch(ignoreMissingFile);
    await rename(requestScopedMetaPath, attachmentMetaPath(dstDir, id));
  }
}

function ignoreMissingFile(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT") throw error;
}

export async function finalizeWorkbenchAttachments(
  storagePath: string,
  ids: readonly string[],
  claimKey: string,
) {
  if (!ids.length) return;
  const reservations = reservationDir(storagePath);
  for (const id of ids)
    await rename(
      `${attachmentMetaPath(reservations, id)}.${claimKey}`,
      attachmentMetaPath(claimedDir(storagePath), id),
    ).catch(ignoreMissingFile);
}

export async function pendingAttachment(storagePath: string, id: string) {
  const dir = pendingDir(storagePath);
  const meta = await readAttachmentMeta(attachmentMetaPath(dir, id));
  if (!meta || meta.id !== id) return null;
  return { ...meta, diskPath: attachmentDataPath(dir, id) };
}

export async function setReportSharing(
  storagePath: string,
  id: string,
  actorId: string,
  shared: boolean,
  expectedVersion: number,
) {
  const path = attachmentMetaPath(claimedDir(storagePath), id);
  const meta = await readAttachmentMeta(path);
  if (!meta || meta.reportOwner !== actorId) return null;
  const version = meta.sharingVersion ?? 0;
  if (expectedVersion !== version)
    return {
      attachmentId: id,
      conflict: true,
      shared: !meta.privateReport,
      sharingVersion: version,
    };
  const sharingVersion = version + 1;
  const temporary = `${path}.${crypto.randomUUID()}`;
  await writeFile(
    temporary,
    JSON.stringify({ ...meta, privateReport: !shared, sharingVersion }),
    { mode: 0o600 },
  );
  await rename(temporary, path);
  return { attachmentId: id, shared, sharingVersion };
}

export async function resolveClaimedWorkbenchAttachment(
  storagePath: string,
  attachmentId: string,
): Promise<WorkbenchSubmittedFile | null> {
  const dir = claimedDir(storagePath);
  const dataPath = attachmentDataPath(dir, attachmentId);
  const metaPath = attachmentMetaPath(dir, attachmentId);
  if (!existsSync(dataPath)) return null;
  if (!existsSync(metaPath)) {
    const reservations = reservationDir(storagePath);
    if (!existsSync(reservations)) return null;
    for await (const entry of await opendir(reservations)) {
      const parts = reservationParts(entry.name);
      if (parts?.id !== attachmentId) continue;
      if (
        await readInteractiveSubmissionId(
          storagePath,
          parts.actorId,
          parts.requestId,
        )
      )
        await rename(join(reservations, entry.name), metaPath);
      break;
    }
  }
  const meta = await readAttachmentMeta(metaPath);
  if (!meta || meta.privateReport) return null;
  return {
    id: meta.id,
    name: meta.name,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
    diskPath: dataPath,
  };
}

export function safeDownloadContentType(rawMimeType: string): string {
  const mime = sanitizeWorkbenchAttachmentMimeType(rawMimeType);
  if (UNSAFE_DOWNLOAD_MIME_TYPES.has(mime) || mime.includes("+xml")) {
    return "application/octet-stream";
  }
  return mime;
}

export function formatContentDispositionAttachment(fileName: string): string {
  const safeName = sanitizeWorkbenchAttachmentName(fileName);
  const asciiFallback = safeName
    .replace(/["\\]/g, "_")
    .replace(/[^\x20-\x7e]/g, "_")
    .trim();
  const encoded = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback || "attachment"}"; filename*=UTF-8''${encoded}`;
}
