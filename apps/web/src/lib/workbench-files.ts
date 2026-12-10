import {
  formatWorkbenchAttachmentSize,
  sanitizeWorkbenchAttachmentMimeType,
  sanitizeWorkbenchAttachmentName,
  WORKBENCH_MAX_FILE_BYTES,
  WORKBENCH_MAX_FILES_PER_MESSAGE,
  workbenchUploadedAttachmentSchema,
  type WorkbenchUploadedAttachment,
} from "@concord/contracts";
import {
  deleteApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAttachmentsAttachmentId,
  getPostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAttachmentsUrl,
} from "@/api/generated/concord";
import { isSupportedWorkbenchImageType } from "./workbench-images";

export const WORKBENCH_LARGE_PASTE_BYTES = 32 * 1024;

export interface StagedWorkbenchFile {
  id: string;
  file: File;
  name: string;
  mimeType: string;
  sizeBytes: number;
  status: "uploading" | "ready" | "error";
  progress: number;
  uploadedId?: string | undefined;
  error?: string | undefined;
}

const MAX_FILE_MB = Math.round(WORKBENCH_MAX_FILE_BYTES / (1024 * 1024));
const MAX_COUNT_ERROR = `You can attach up to ${WORKBENCH_MAX_FILES_PER_MESSAGE} files per message.`;

export function extractClipboardFiles(
  dataTransfer: DataTransfer | null | undefined,
): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length === 0 && dataTransfer.files) {
    for (const file of Array.from(dataTransfer.files)) {
      files.push(file);
    }
  }
  return files;
}

export function partitionWorkbenchFiles(files: Iterable<File>): {
  images: File[];
  files: File[];
} {
  const images: File[] = [];
  const otherFiles: File[] = [];
  for (const file of files) {
    if (isSupportedWorkbenchImageType(file.type)) {
      images.push(file);
    } else {
      otherFiles.push(file);
    }
  }
  return { images, files: otherFiles };
}

export function maybeCreateLargePasteFile(text: string): File | null {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength < WORKBENCH_LARGE_PASTE_BYTES) return null;
  return new File([bytes], "pasted-text.txt", { type: "text/plain" });
}

export function stageWorkbenchFiles(
  files: Iterable<File>,
  existingCount: number,
): { accepted: StagedWorkbenchFile[]; errors: string[] } {
  const accepted: StagedWorkbenchFile[] = [];
  const errors: string[] = [];
  let remainingCount = Math.max(
    0,
    WORKBENCH_MAX_FILES_PER_MESSAGE - existingCount,
  );

  for (const file of files) {
    if (remainingCount <= 0) {
      errors.push(MAX_COUNT_ERROR);
      break;
    }
    const name = sanitizeWorkbenchAttachmentName(file.name || "attachment");
    if (file.size <= 0) {
      errors.push(`"${name}" is empty.`);
      continue;
    }
    if (file.size > WORKBENCH_MAX_FILE_BYTES) {
      errors.push(`"${name}" exceeds the ${MAX_FILE_MB} MB limit.`);
      continue;
    }
    accepted.push({
      id:
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      name,
      mimeType: sanitizeWorkbenchAttachmentMimeType(file.type),
      sizeBytes: file.size,
      status: "uploading",
      progress: 0,
    });
    remainingCount -= 1;
  }

  return { accepted, errors };
}

export function uploadWorkbenchFile(input: {
  workspaceId: string;
  threadId: string;
  file: File;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<WorkbenchUploadedAttachment> {
  const name = sanitizeWorkbenchAttachmentName(input.file.name || "attachment");
  const mimeType = sanitizeWorkbenchAttachmentMimeType(input.file.type);
  const url =
    getPostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAttachmentsUrl(
      input.workspaceId,
      input.threadId,
      { name, mimeType },
    );

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException("Upload aborted", "AbortError"));
    };
    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
    }
    const cleanup = () => {
      input.signal?.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.min(
        100,
        Math.round((event.loaded / event.total) * 100),
      );
      input.onProgress?.(percent);
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error(`Failed to upload "${name}".`));
    };

    xhr.onload = () => {
      cleanup();
      let parsedBody: unknown = null;
      try {
        parsedBody = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        parsedBody = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const validated =
          workbenchUploadedAttachmentSchema.safeParse(parsedBody);
        if (validated.success) {
          input.onProgress?.(100);
          resolve(validated.data);
          return;
        }
        reject(new Error(`Invalid upload response for "${name}".`));
        return;
      }
      const message =
        typeof parsedBody === "object" &&
        parsedBody !== null &&
        "message" in parsedBody &&
        typeof parsedBody.message === "string"
          ? parsedBody.message
          : `Upload failed (${xhr.status})`;
      reject(new Error(message));
    };

    xhr.send(input.file);
  });
}

export async function deleteUploadedWorkbenchFile(input: {
  workspaceId: string;
  threadId: string;
  attachmentId: string;
}): Promise<void> {
  try {
    await deleteApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdAttachmentsAttachmentId(
      input.workspaceId,
      input.threadId,
      input.attachmentId,
    );
  } catch {}
}

export { formatWorkbenchAttachmentSize };
