import { z } from "zod";

export const WORKBENCH_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export const WORKBENCH_MAX_IMAGES_PER_MESSAGE = 8;
export const WORKBENCH_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const WORKBENCH_MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
export const WORKBENCH_MESSAGE_BODY_LIMIT_BYTES = 36 * 1024 * 1024;
export const WORKBENCH_MAX_IMAGE_NAME_LENGTH = 200;
export const WORKBENCH_MAX_IMAGE_BASE64_LENGTH = Math.ceil(
  (WORKBENCH_MAX_IMAGE_BYTES * 4) / 3 + 4,
);

export const workbenchImageMimeTypeSchema = z.enum(WORKBENCH_IMAGE_MIME_TYPES);

export const workbenchNonNegativeIntParamSchema = z
  .string()
  .regex(/^\d+$/, "Expected a non-negative integer")
  .transform(Number)
  .refine(Number.isSafeInteger, "Integer out of range");

export function estimateBase64ByteLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

export const workbenchImageInputSchema = z
  .object({
    mimeType: workbenchImageMimeTypeSchema,
    data: z
      .string()
      .min(4)
      .max(WORKBENCH_MAX_IMAGE_BASE64_LENGTH)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Image data must be base64-encoded")
      .refine(
        (value) => value.length % 4 === 0,
        "Image data must be base64-encoded",
      ),
    name: z
      .string()
      .trim()
      .min(1)
      .max(WORKBENCH_MAX_IMAGE_NAME_LENGTH)
      .optional(),
  })
  .strict();

export const workbenchImagesInputSchema = z
  .array(workbenchImageInputSchema)
  .max(WORKBENCH_MAX_IMAGES_PER_MESSAGE)
  .refine(
    (images) =>
      images.reduce(
        (total, img) => total + estimateBase64ByteLength(img.data),
        0,
      ) <= WORKBENCH_MAX_TOTAL_IMAGE_BYTES,
    `Total attached image size cannot exceed ${Math.round(WORKBENCH_MAX_TOTAL_IMAGE_BYTES / (1024 * 1024))} MB`,
  );

export const workbenchTranscriptImageSchema = z
  .object({
    index: z.number().int().nonnegative(),
    mimeType: z.string().min(1),
  })
  .strict();

export type WorkbenchImageMimeType = z.infer<
  typeof workbenchImageMimeTypeSchema
>;
export type WorkbenchImageInput = z.infer<typeof workbenchImageInputSchema>;
export type WorkbenchTranscriptImage = z.infer<
  typeof workbenchTranscriptImageSchema
>;
