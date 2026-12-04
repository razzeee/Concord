import { afterEach, describe, expect, test, vi } from "vitest";
import {
  WORKBENCH_MAX_IMAGE_BYTES,
  WORKBENCH_MAX_IMAGES_PER_MESSAGE,
  WORKBENCH_MAX_TOTAL_IMAGE_BYTES,
} from "@concord/contracts";
import {
  isSupportedWorkbenchImageType,
  mergeStagedWorkbenchImages,
  stageWorkbenchImageFiles,
  type StagedWorkbenchImage,
} from "./workbench-images";

describe("workbench image helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("recognizes supported image mime types", () => {
    expect(isSupportedWorkbenchImageType("image/png")).toBe(true);
    expect(isSupportedWorkbenchImageType("image/jpeg")).toBe(true);
    expect(isSupportedWorkbenchImageType("image/webp")).toBe(true);
    expect(isSupportedWorkbenchImageType("image/gif")).toBe(true);
    expect(isSupportedWorkbenchImageType("image/svg+xml")).toBe(false);
    expect(isSupportedWorkbenchImageType("application/pdf")).toBe(false);
  });

  test("rejects unsupported, empty, oversized, and excess files", async () => {
    const svg = new File(["<svg/>"], "icon.svg", { type: "image/svg+xml" });
    const empty = new File([], "empty.png", { type: "image/png" });
    const huge = new File(
      [new Uint8Array(WORKBENCH_MAX_IMAGE_BYTES + 1)],
      "huge.png",
      {
        type: "image/png",
      },
    );

    const result = await stageWorkbenchImageFiles([svg, empty, huge], 0);
    expect(result.accepted).toHaveLength(0);
    expect(result.errors).toHaveLength(3);

    const excess = await stageWorkbenchImageFiles(
      [
        new File([new Uint8Array([1, 2, 3])], "extra.png", {
          type: "image/png",
        }),
      ],
      WORKBENCH_MAX_IMAGES_PER_MESSAGE,
    );
    expect(excess.accepted).toHaveLength(0);
    expect(excess.errors[0]).toContain(
      `up to ${WORKBENCH_MAX_IMAGES_PER_MESSAGE} images`,
    );

    const overBudget = await stageWorkbenchImageFiles(
      [
        new File([new Uint8Array(9 * 1024 * 1024)], "third.png", {
          type: "image/png",
        }),
      ],
      2,
      WORKBENCH_MAX_TOTAL_IMAGE_BYTES - 1024,
    );
    expect(overBudget.accepted).toHaveLength(0);
    expect(overBudget.errors[0]).toContain("24 MB");
  });

  test("mergeStagedWorkbenchImages enforces count and total byte caps atomically", () => {
    const makeImg = (id: string, sizeBytes: number): StagedWorkbenchImage => ({
      id,
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes,
      previewUrl: `blob:${id}`,
      data: "AA==",
    });
    const existing = [
      makeImg("a", 10 * 1024 * 1024),
      makeImg("b", 10 * 1024 * 1024),
    ];
    const incoming = [
      makeImg("c", 5 * 1024 * 1024),
      makeImg("e", 6 * 1024 * 1024),
      makeImg("d", 1024),
    ];
    const merged = mergeStagedWorkbenchImages(existing, incoming);
    expect(merged.next.map((i) => i.id)).toEqual(["a", "b", "d"]);
    expect(merged.rejected.map((i) => i.id)).toEqual(["c", "e"]);
    expect(merged.errors).toHaveLength(1);
    expect(merged.errors[0]).toContain("24 MB");
  });
});
