import {
  WORKBENCH_IMAGE_MIME_TYPES,
  WORKBENCH_MAX_IMAGE_BYTES,
  WORKBENCH_MAX_IMAGE_NAME_LENGTH,
  WORKBENCH_MAX_IMAGES_PER_MESSAGE,
  WORKBENCH_MAX_TOTAL_IMAGE_BYTES,
  type WorkbenchImageInput,
  type WorkbenchImageMimeType,
} from "@concord/contracts";

export interface StagedWorkbenchImage {
  id: string;
  name: string;
  mimeType: WorkbenchImageMimeType;
  sizeBytes: number;
  previewUrl: string;
  data: string;
}

export const WORKBENCH_IMAGE_ACCEPT = WORKBENCH_IMAGE_MIME_TYPES.join(",");

const MIME_SET = new Set<string>(WORKBENCH_IMAGE_MIME_TYPES);

const EXTENSION_BY_MIME: Record<WorkbenchImageMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const MAX_IMAGE_MB = Math.round(WORKBENCH_MAX_IMAGE_BYTES / (1024 * 1024));
const MAX_TOTAL_MB = Math.round(
  WORKBENCH_MAX_TOTAL_IMAGE_BYTES / (1024 * 1024),
);
const MAX_COUNT_ERROR = `You can attach up to ${WORKBENCH_MAX_IMAGES_PER_MESSAGE} images per message.`;
const MAX_TOTAL_BYTES_ERROR = `Total attached image size cannot exceed ${MAX_TOTAL_MB} MB per message.`;

export function isSupportedWorkbenchImageType(
  mimeType: string,
): mimeType is WorkbenchImageMimeType {
  return MIME_SET.has(mimeType);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error(`Could not read "${file.name || "image"}".`));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIndex = result.indexOf(",");
      if (commaIndex === -1) {
        reject(new Error(`Could not encode "${file.name || "image"}".`));
        return;
      }
      const base64 = result.slice(commaIndex + 1);
      if (!base64) {
        reject(new Error(`"${file.name || "image"}" is empty.`));
        return;
      }
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

export function extractClipboardImageFiles(
  dataTransfer: DataTransfer | null | undefined,
): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== "file") continue;
      if (item.type && !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file && file.type.startsWith("image/")) files.push(file);
    }
  }
  if (files.length === 0 && dataTransfer.files) {
    for (const file of Array.from(dataTransfer.files)) {
      if (file.type.startsWith("image/")) files.push(file);
    }
  }
  return files;
}

export function hasDraggedFiles(
  dataTransfer: DataTransfer | null | undefined,
): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

export function totalStagedImageBytes(
  images: readonly StagedWorkbenchImage[],
): number {
  return images.reduce((sum, img) => sum + img.sizeBytes, 0);
}

export async function stageWorkbenchImageFiles(
  files: Iterable<File>,
  existingCount: number,
  existingBytes = 0,
): Promise<{ accepted: StagedWorkbenchImage[]; errors: string[] }> {
  const accepted: StagedWorkbenchImage[] = [];
  const errors: string[] = [];
  let remainingCount = Math.max(
    0,
    WORKBENCH_MAX_IMAGES_PER_MESSAGE - existingCount,
  );
  let remainingBytes = Math.max(
    0,
    WORKBENCH_MAX_TOTAL_IMAGE_BYTES - existingBytes,
  );

  for (const file of files) {
    if (remainingCount <= 0) {
      errors.push(MAX_COUNT_ERROR);
      break;
    }
    if (!isSupportedWorkbenchImageType(file.type)) {
      errors.push(
        `"${file.name || "File"}" is not a supported image (use PNG, JPEG, WebP, or GIF).`,
      );
      continue;
    }
    if (file.size <= 0) {
      errors.push(`"${file.name || "Image"}" is empty.`);
      continue;
    }
    if (file.size > WORKBENCH_MAX_IMAGE_BYTES) {
      errors.push(
        `"${file.name || "Image"}" exceeds the ${MAX_IMAGE_MB} MB limit.`,
      );
      continue;
    }
    if (file.size > remainingBytes) {
      if (!errors.includes(MAX_TOTAL_BYTES_ERROR)) {
        errors.push(MAX_TOTAL_BYTES_ERROR);
      }
      continue;
    }
    try {
      const data = await readFileAsBase64(file);
      const previewUrl = URL.createObjectURL(file);
      const fallbackName = `pasted-image.${EXTENSION_BY_MIME[file.type]}`;
      accepted.push({
        id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: (file.name?.trim() || fallbackName).slice(
          0,
          WORKBENCH_MAX_IMAGE_NAME_LENGTH,
        ),
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl,
        data,
      });
      remainingCount -= 1;
      remainingBytes -= file.size;
    } catch (err) {
      errors.push(
        err instanceof Error ? err.message : "Could not read attached image.",
      );
    }
  }

  return { accepted, errors };
}

export function mergeStagedWorkbenchImages(
  existing: readonly StagedWorkbenchImage[],
  incoming: readonly StagedWorkbenchImage[],
): {
  next: StagedWorkbenchImage[];
  rejected: StagedWorkbenchImage[];
  errors: string[];
} {
  const next = [...existing];
  const rejected: StagedWorkbenchImage[] = [];
  const errors: string[] = [];
  let totalBytes = totalStagedImageBytes(existing);

  for (const img of incoming) {
    if (next.length >= WORKBENCH_MAX_IMAGES_PER_MESSAGE) {
      rejected.push(img);
      if (!errors.includes(MAX_COUNT_ERROR)) errors.push(MAX_COUNT_ERROR);
      continue;
    }
    if (totalBytes + img.sizeBytes > WORKBENCH_MAX_TOTAL_IMAGE_BYTES) {
      rejected.push(img);
      if (!errors.includes(MAX_TOTAL_BYTES_ERROR)) {
        errors.push(MAX_TOTAL_BYTES_ERROR);
      }
      continue;
    }
    next.push(img);
    totalBytes += img.sizeBytes;
  }

  return { next, rejected, errors };
}

export function toWorkbenchImageInputs(
  images: readonly StagedWorkbenchImage[],
): WorkbenchImageInput[] {
  return images.map((img) => ({
    mimeType: img.mimeType,
    data: img.data,
    name: img.name,
  }));
}

export function revokeStagedWorkbenchImages(
  images: readonly StagedWorkbenchImage[],
): void {
  for (const img of images) {
    URL.revokeObjectURL(img.previewUrl);
  }
}
