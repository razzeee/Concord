import { describe, expect, test } from "vitest";
import {
  WORKBENCH_MAX_IMAGES_PER_MESSAGE,
  workbenchImageInputSchema,
  workbenchImagesInputSchema,
} from "./workbench-images.js";

const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("workbench image contracts", () => {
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
    const formats = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    const valid = Array.from(
      { length: WORKBENCH_MAX_IMAGES_PER_MESSAGE },
      (_, index) => ({
        mimeType: formats[index % formats.length]!,
        data: VALID_PNG_BASE64,
      }),
    );
    expect(workbenchImagesInputSchema.parse(valid)).toEqual(valid);

    expect(() =>
      workbenchImagesInputSchema.parse([...valid, valid[0]]),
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
