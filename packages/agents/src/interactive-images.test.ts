import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import {
  openInteractivePiSession,
  WorkbenchImageError,
  type InteractiveSessionHandle,
} from "./interactive.js";
import * as pi from "./pi-durable.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("submits user images with and without text and retrieves image bytes by entry", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-images-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model, input: ["text", "image"] }],
  });
  faux.setResponses([
    fauxAssistantMessage("Saw your screenshot"),
    fauxAssistantMessage("Saw your image-only message"),
  ]);
  models.models.setProvider(faux.provider);
  const providerSpy = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  let session: InteractiveSessionHandle | undefined;
  try {
    session = await openInteractivePiSession(config);
    await session.submit(
      "Look at this bug",
      "follow-up",
      { id: "user-1", name: "Ada Lovelace", email: "ada@example.com" },
      [{ mimeType: "image/png", data: TINY_PNG_BASE64, name: "bug.png" }],
    );

    await vi.waitFor(async () => {
      const view = await session!.snapshot();
      expect(view.busy).toBe(false);
      expect(
        view.items.some(
          (i) =>
            i.kind === "assistant" && i.text.includes("Saw your screenshot"),
        ),
      ).toBe(true);
    });

    await session.submit("", "follow-up", "user-1", [
      { mimeType: "image/png", data: TINY_PNG_BASE64, name: "only.png" },
    ]);

    await vi.waitFor(async () => {
      const view = await session!.snapshot();
      expect(view.busy).toBe(false);
      expect(
        view.items.some(
          (i) =>
            i.kind === "assistant" &&
            i.text.includes("Saw your image-only message"),
        ),
      ).toBe(true);
    });

    const view = await session.snapshot();
    const userItems = view.items.filter((i) => i.kind === "user");
    expect(userItems).toHaveLength(2);

    expect(userItems[0]!.text).toBe("Look at this bug");
    expect(userItems[0]!.images).toEqual([{ index: 0, mimeType: "image/png" }]);

    expect(userItems[1]!.text).toBe("");
    expect(userItems[1]!.images).toEqual([{ index: 0, mimeType: "image/png" }]);

    const firstImage = await session.getEntryImage(userItems[0]!.id, 0);
    expect(firstImage).not.toBeNull();
    expect(firstImage!.mimeType).toBe("image/png");
    expect(firstImage!.data.byteLength).toBeGreaterThan(0);

    expect(await session.getEntryImage(userItems[0]!.id, 1)).toBeNull();
    expect(await session.getEntryImage("not-a-number", 0)).toBeNull();
    expect(await session.getEntryImage("999999", 0)).toBeNull();

    const assistantItem = view.items.find((i) => i.kind === "assistant");
    expect(assistantItem).toBeDefined();
    expect(await session.getEntryImage(assistantItem!.id, 0)).toBeNull();

    await expect(
      session.submit("Bad image", "follow-up", "user-1", [
        {
          mimeType: "image/png",
          data: Buffer.from("not actually a png").toString("base64"),
        },
      ]),
    ).rejects.toBeInstanceOf(WorkbenchImageError);
  } finally {
    await session?.close();
    providerSpy.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("rejects image submission when the active model does not support images", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-images-text-only-"));
  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "text-only",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model, input: ["text"] }],
  });
  models.models.setProvider(faux.provider);
  const providerSpy = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  let session: InteractiveSessionHandle | undefined;
  try {
    session = await openInteractivePiSession(config);
    await expect(
      session.submit("See image", "follow-up", "user-1", [
        { mimeType: "image/png", data: TINY_PNG_BASE64, name: "bug.png" },
      ]),
    ).rejects.toBeInstanceOf(WorkbenchImageError);
  } finally {
    await session?.close();
    providerSpy.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});
