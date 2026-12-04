import { describe, expect, test } from "vitest";
import {
  WORKBENCH_MAX_IMAGES_PER_MESSAGE,
  workbenchImageInputSchema,
  workbenchImagesInputSchema,
} from "./workbench-images.js";

const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("workbench image contracts", () => {
  test("accepts valid PNG/JPEG/WebP/GIF payloads", () => {
    for (const mimeType of [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
    ] as const) {
      const parsed = workbenchImageInputSchema.parse({
        mimeType,
        data: VALID_PNG_BASE64,
        name: "screenshot.png",
      });
      expect(parsed.mimeType).toBe(mimeType);
    }
  });

  test("rejects unsupported mime types and invalid base64", () => {
    expect(() =>
      workbenchImageInputSchema.parse({
        mimeType: "image/svg+xml",
        data: VALID_PNG_BASE64,
      }),
    ).toThrow();

    expect(() =>
      workbenchImageInputSchema.parse({
        mimeType: "image/png",
        data: "data:image/png;base64,not-raw-base64",
      }),
    ).toThrow();

    expect(() =>
      workbenchImageInputSchema.parse({
        mimeType: "image/png",
        data: "ABC",
      }),
    ).toThrow();

    expect(() =>
      workbenchImageInputSchema.parse({
        mimeType: "image/png",
        data: "AAAA===",
      }),
    ).toThrow();
  });

  test("enforces max images per message", () => {
    const valid = Array.from(
      { length: WORKBENCH_MAX_IMAGES_PER_MESSAGE },
      () => ({
        mimeType: "image/png" as const,
        data: VALID_PNG_BASE64,
      }),
    );
    expect(workbenchImagesInputSchema.parse(valid)).toHaveLength(
      WORKBENCH_MAX_IMAGES_PER_MESSAGE,
    );

    expect(() =>
      workbenchImagesInputSchema.parse([
        ...valid,
        { mimeType: "image/png" as const, data: VALID_PNG_BASE64 },
      ]),
    ).toThrow();
  });

  test("enforces total image byte budget across attachments", () => {
    const nineMbBase64 = Buffer.alloc(9 * 1024 * 1024).toString("base64");
    expect(() =>
      workbenchImagesInputSchema.parse([
        { mimeType: "image/png", data: nineMbBase64 },
        { mimeType: "image/png", data: nineMbBase64 },
        { mimeType: "image/png", data: nineMbBase64 },
      ]),
    ).toThrow(/24 MB/);
  });
});
