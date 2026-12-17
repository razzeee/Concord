import { z } from "zod";

export const WORKBENCH_MAX_FILES_PER_MESSAGE = 20;
export const WORKBENCH_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const WORKBENCH_MAX_FILE_NAME_LENGTH = 200;
export const WORKBENCH_MAX_FILE_MIME_LENGTH = 160;

export const WORKBENCH_ATTACHMENT_ID_REGEX =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-[a-z0-9]{1,12}$/;

export const WORKBENCH_SAFE_FILE_EXTENSIONS = new Set<string>([
  "txt",
  "md",
  "markdown",
  "rst",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "log",
  "sql",
  "graphql",
  "gql",
  "proto",
  "pdf",
  "rtf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "epub",
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "py",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "scss",
  "sass",
  "less",
  "java",
  "kt",
  "kts",
  "go",
  "rs",
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "cs",
  "rb",
  "php",
  "swift",
  "scala",
  "lua",
  "r",
  "pl",
  "ex",
  "exs",
  "erl",
  "hs",
  "ml",
  "clj",
  "dart",
  "zig",
  "nim",
  "tf",
  "hcl",
  "dockerfile",
  "diff",
  "patch",
  "xml",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "bmp",
  "ico",
  "heic",
  "heif",
  "tiff",
  "tif",
  "mp3",
  "wav",
  "ogg",
  "m4a",
  "flac",
  "aac",
  "mp4",
  "webm",
  "mov",
  "avi",
  "mkv",
  "wasm",
  "parquet",
  "sqlite",
  "db",
  "bin",
]);

const EXTENSION_BY_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/gzip": "gz",
  "application/x-tar": "tar",
  "application/json": "json",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/yaml": "yaml",
  "text/yaml": "yaml",
  "application/x-yaml": "yaml",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
};

export function sanitizeWorkbenchAttachmentName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f[\]<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, WORKBENCH_MAX_FILE_NAME_LENGTH);
  return cleaned || "attachment";
}

export function sanitizeWorkbenchAttachmentMimeType(
  rawMimeType: string | undefined,
): string {
  const raw = (rawMimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    raw.length > 0 &&
    raw.length <= WORKBENCH_MAX_FILE_MIME_LENGTH &&
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(raw)
  ) {
    return raw;
  }
  return "application/octet-stream";
}

export function inferSafeWorkbenchFileExtension(
  fileName: string,
  mimeType?: string,
): string {
  const sanitized = sanitizeWorkbenchAttachmentName(fileName);
  const dot = sanitized.lastIndexOf(".");
  if (dot > 0 && dot < sanitized.length - 1) {
    const ext = sanitized.slice(dot + 1).toLowerCase();
    if (WORKBENCH_SAFE_FILE_EXTENSIONS.has(ext)) {
      return ext;
    }
  }
  if (mimeType) {
    const normalized = sanitizeWorkbenchAttachmentMimeType(mimeType);
    const mapped = EXTENSION_BY_MIME[normalized];
    if (mapped && WORKBENCH_SAFE_FILE_EXTENSIONS.has(mapped)) {
      return mapped;
    }
  }
  return "bin";
}

export function formatByteCount(
  bytes: number,
  style: "storage" | "file" | "attachment" = "file",
): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const decimal = style === "storage";
  const base = decimal ? 1000 : 1024;
  const units = ["B", decimal ? "kB" : "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  while (bytes >= base && index < units.length - 1) {
    bytes /= base;
    index++;
  }
  if (decimal)
    return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[index]}`;
  const fractional =
    index > 0 && (style === "file" || bytes < 10 || index >= 3);
  return `${bytes.toFixed(fractional ? 1 : 0)} ${units[index]}`;
}

export function formatWorkbenchAttachmentSize(bytes: number): string {
  return formatByteCount(bytes, "attachment");
}

export const workbenchAttachmentIdSchema = z
  .string()
  .regex(WORKBENCH_ATTACHMENT_ID_REGEX, "Invalid attachment ID");

export const workbenchReportReadSchema = z.object({
  sessionId: z.uuid(),
  attachmentId: workbenchAttachmentIdSchema,
  textOffset: z.int().nonnegative().default(0),
});

export const workbenchReportPageSchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  text: z.string(),
  nextTextOffset: z.int().positive().optional(),
});

export const workbenchUploadedAttachmentSchema = z
  .object({
    id: workbenchAttachmentIdSchema,
    name: z.string().trim().min(1).max(WORKBENCH_MAX_FILE_NAME_LENGTH),
    mimeType: z.string().trim().min(1).max(WORKBENCH_MAX_FILE_MIME_LENGTH),
    sizeBytes: z.number().int().positive().max(WORKBENCH_MAX_FILE_BYTES),
  })
  .strict();

export const workbenchMessageAttachmentIdsSchema = z
  .array(workbenchAttachmentIdSchema)
  .max(WORKBENCH_MAX_FILES_PER_MESSAGE);

export const workbenchTranscriptAttachmentSchema = z
  .object({
    id: workbenchAttachmentIdSchema,
    name: z.string().min(1),
    mimeType: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();

export type WorkbenchUploadedAttachment = z.infer<
  typeof workbenchUploadedAttachmentSchema
>;
export type WorkbenchTranscriptAttachment = z.infer<
  typeof workbenchTranscriptAttachmentSchema
>;
