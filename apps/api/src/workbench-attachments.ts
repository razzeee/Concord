import crypto from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { WorkbenchSubmittedFile } from "@concord/agents/interactive";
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
  createdAt: z.string(),
});

type StoredAttachmentMeta = z.infer<typeof storedAttachmentMetaSchema>;

function parseAttachmentExtension(attachmentId: string): string {
  const parsed = workbenchAttachmentIdSchema.safeParse(attachmentId);
  if (!parsed.success) {
    throw new WorkbenchAttachmentError(
      400,
      "invalid_attachment_id",
      "Invalid attachment ID",
    );
  }
  const lastDash = attachmentId.lastIndexOf("-");
  return attachmentId.slice(lastDash + 1);
}

function pendingDir(storagePath: string): string {
  return join(storagePath, "attachments", "pending");
}

function claimedDir(storagePath: string): string {
  return join(storagePath, "attachments", "claimed");
}

function attachmentDataPath(dir: string, id: string): string {
  const ext = parseAttachmentExtension(id);
  return join(dir, `${id}.${ext}`);
}

function attachmentMetaPath(dir: string, id: string): string {
  parseAttachmentExtension(id);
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
): Promise<number> {
  if (!existsSync(worktreeRoot)) return 0;
  let removed = 0;
  try {
    const workspaces = await readdir(worktreeRoot, { withFileTypes: true });
    for (const ws of workspaces) {
      if (!ws.isDirectory()) continue;
      const sessionsDir = join(worktreeRoot, ws.name, "sessions");
      if (!existsSync(sessionsDir)) continue;
      const sessions = await readdir(sessionsDir, { withFileTypes: true });
      for (const session of sessions) {
        if (!session.isDirectory()) continue;
        removed += await sweepStalePendingWorkbenchAttachments(
          join(sessionsDir, session.name),
          nowMs,
        );
      }
    }
  } catch {}
  return removed;
}

export async function storePendingWorkbenchAttachment(input: {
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
  void sweepStalePendingWorkbenchAttachments(input.storagePath);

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
  let deleted = false;
  for (const path of [dataPath, metaPath]) {
    try {
      await unlink(path);
      deleted = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
  return deleted;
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
): Promise<WorkbenchSubmittedFile[]> {
  if (attachmentIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(attachmentIds));
  const srcDir = pendingDir(storagePath);
  const dstDir = claimedDir(storagePath);

  const verified: Array<{
    id: string;
    meta: StoredAttachmentMeta;
    srcData: string;
    srcMeta: string;
    dstData: string;
    dstMeta: string;
  }> = [];

  for (const id of uniqueIds) {
    const srcData = attachmentDataPath(srcDir, id);
    const srcMeta = attachmentMetaPath(srcDir, id);
    const meta = await readAttachmentMeta(srcMeta);
    if (!meta || !existsSync(srcData)) {
      throw new WorkbenchAttachmentError(
        400,
        "attachment_not_found",
        "One or more uploaded files expired or could not be found. Please attach them again.",
      );
    }
    verified.push({
      id,
      meta,
      srcData,
      srcMeta,
      dstData: attachmentDataPath(dstDir, id),
      dstMeta: attachmentMetaPath(dstDir, id),
    });
  }

  await mkdir(dstDir, { recursive: true });
  const moved: Array<{
    item: (typeof verified)[number];
    dataMoved: boolean;
    metaMoved: boolean;
  }> = [];
  try {
    for (const item of verified) {
      const record = { item, dataMoved: false, metaMoved: false };
      moved.push(record);
      await rename(item.srcData, item.dstData);
      record.dataMoved = true;
      await rename(item.srcMeta, item.dstMeta);
      record.metaMoved = true;
    }
  } catch (err) {
    for (const record of moved) {
      if (record.dataMoved) {
        await rename(record.item.dstData, record.item.srcData).catch(() => {});
      }
      if (record.metaMoved) {
        await rename(record.item.dstMeta, record.item.srcMeta).catch(() => {});
      }
    }
    throw err;
  }

  return moved.map(({ item }) => ({
    id: item.id,
    name: item.meta.name,
    mimeType: item.meta.mimeType,
    sizeBytes: item.meta.sizeBytes,
    diskPath: item.dstData,
  }));
}

export async function rollbackClaimedWorkbenchAttachments(
  storagePath: string,
  claimed: readonly WorkbenchSubmittedFile[],
): Promise<void> {
  if (claimed.length === 0) return;
  const srcDir = claimedDir(storagePath);
  const dstDir = pendingDir(storagePath);
  await mkdir(dstDir, { recursive: true });
  for (const file of claimed) {
    try {
      await rename(
        attachmentDataPath(srcDir, file.id),
        attachmentDataPath(dstDir, file.id),
      ).catch(() => {});
      await rename(
        attachmentMetaPath(srcDir, file.id),
        attachmentMetaPath(dstDir, file.id),
      ).catch(() => {});
    } catch {}
  }
}

export async function resolveClaimedWorkbenchAttachment(
  storagePath: string,
  attachmentId: string,
): Promise<WorkbenchSubmittedFile | null> {
  const dir = claimedDir(storagePath);
  const dataPath = attachmentDataPath(dir, attachmentId);
  const metaPath = attachmentMetaPath(dir, attachmentId);
  const meta = await readAttachmentMeta(metaPath);
  if (!meta || !existsSync(dataPath)) return null;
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
