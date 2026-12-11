import { describe, expect, it } from "vitest";
import {
  WORKBENCH_MAX_FILE_BYTES,
  WORKBENCH_MAX_FILES_PER_MESSAGE,
} from "@concord/contracts";
import {
  maybeCreateLargePasteFile,
  partitionWorkbenchFiles,
  stageWorkbenchFiles,
  WORKBENCH_LARGE_PASTE_BYTES,
} from "./workbench-files";

describe("workbench-files web helpers", () => {
  it("partitions supported images from generic files", () => {
    const images = ["png", "jpeg", "webp", "gif"].map(
      (format) =>
        new File([format], `shot.${format}`, { type: `image/${format}` }),
    );
    const pdf = new File(["pdf"], "spec.pdf", { type: "application/pdf" });
    const csv = new File(["a,b"], "data.csv", { type: "text/csv" });
    const svg = new File(["<svg/>"], "icon.svg", { type: "image/svg+xml" });

    const result = partitionWorkbenchFiles([...images, pdf, csv, svg]);
    expect(result.images).toEqual(images);
    expect(result.files).toEqual([pdf, csv, svg]);
  });

  it("validates empty files, oversize files, and max file count", () => {
    const empty = new File([], "empty.txt", { type: "text/plain" });
    const valid = new File(["hello"], "note.txt", { type: "text/plain" });
    const oversized = {
      name: "huge.zip",
      type: "application/zip",
      size: WORKBENCH_MAX_FILE_BYTES + 1,
    } as File;

    const { accepted, errors } = stageWorkbenchFiles(
      [empty, valid, oversized],
      0,
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.name).toBe("note.txt");
    expect(accepted[0]?.status).toBe("uploading");
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("empty");
    expect(errors[1]).toContain("limit");

    const atLimit = stageWorkbenchFiles(
      [valid],
      WORKBENCH_MAX_FILES_PER_MESSAGE,
    );
    expect(atLimit.accepted).toHaveLength(0);
    expect(atLimit.errors[0]).toContain(
      String(WORKBENCH_MAX_FILES_PER_MESSAGE),
    );
  });

  it("converts large pastes (>= 32 KiB) into a text file attachment", () => {
    expect(maybeCreateLargePasteFile("short text")).toBeNull();
    const big = "a".repeat(WORKBENCH_LARGE_PASTE_BYTES);
    const file = maybeCreateLargePasteFile(big);
    expect(file).not.toBeNull();
    expect(file?.name).toBe("pasted-text.txt");
    expect(file?.type).toBe("text/plain");
    expect(file?.size).toBe(WORKBENCH_LARGE_PASTE_BYTES);
  });
});
