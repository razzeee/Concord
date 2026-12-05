import { describe, expect, it } from "vitest";
import {
  formatWorkbenchAttachmentSize,
  inferSafeWorkbenchFileExtension,
  sanitizeWorkbenchAttachmentMimeType,
  sanitizeWorkbenchAttachmentName,
  workbenchAttachmentIdSchema,
  workbenchMessageAttachmentIdsSchema,
  workbenchUploadedAttachmentSchema,
} from "./workbench-files.js";

describe("workbench-files contracts", () => {
  it("sanitizes attachment names against traversal, brackets, and control chars", () => {
    expect(sanitizeWorkbenchAttachmentName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeWorkbenchAttachmentName("C:\\tmp\\report [v2].csv")).toBe(
      "report v2.csv",
    );
    expect(sanitizeWorkbenchAttachmentName("bad\u0000\nname\t.pdf")).toBe(
      "badname.pdf",
    );
    expect(sanitizeWorkbenchAttachmentName("   ")).toBe("attachment");
  });

  it("sanitizes MIME types with octet-stream fallback", () => {
    expect(sanitizeWorkbenchAttachmentMimeType("text/csv; charset=utf-8")).toBe(
      "text/csv",
    );
    expect(sanitizeWorkbenchAttachmentMimeType("APPLICATION/PDF")).toBe(
      "application/pdf",
    );
    expect(sanitizeWorkbenchAttachmentMimeType("not a mime")).toBe(
      "application/octet-stream",
    );
    expect(sanitizeWorkbenchAttachmentMimeType(undefined)).toBe(
      "application/octet-stream",
    );
  });

  it("infers allowlisted extensions and falls back to bin for risky or unknown extensions", () => {
    expect(inferSafeWorkbenchFileExtension("report.CSV")).toBe("csv");
    expect(inferSafeWorkbenchFileExtension("archive.zip")).toBe("zip");
    expect(inferSafeWorkbenchFileExtension("page.html")).toBe("bin");
    expect(inferSafeWorkbenchFileExtension("icon.svg")).toBe("bin");
    expect(inferSafeWorkbenchFileExtension("weird.exe")).toBe("bin");
    expect(inferSafeWorkbenchFileExtension("noext", "application/pdf")).toBe(
      "pdf",
    );
  });

  it("formats attachment sizes cleanly", () => {
    expect(formatWorkbenchAttachmentSize(40)).toBe("40 B");
    expect(formatWorkbenchAttachmentSize(1536)).toBe("1.5 KB");
    expect(formatWorkbenchAttachmentSize(25 * 1024)).toBe("25 KB");
    expect(formatWorkbenchAttachmentSize(3.5 * 1024 * 1024)).toBe("3.5 MB");
  });

  it("validates attachment IDs and schemas", () => {
    const validId = "12345678-1234-4123-8123-123456789abc-pdf";
    expect(workbenchAttachmentIdSchema.safeParse(validId).success).toBe(true);
    expect(workbenchAttachmentIdSchema.safeParse("../evil-pdf").success).toBe(
      false,
    );
    expect(
      workbenchUploadedAttachmentSchema.safeParse({
        id: validId,
        name: "spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
      }).success,
    ).toBe(true);
    expect(
      workbenchMessageAttachmentIdsSchema.safeParse([validId]).success,
    ).toBe(true);
  });
});
