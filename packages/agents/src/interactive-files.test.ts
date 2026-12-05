import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import {
  formatAttachedFilePromptLine,
  openInteractivePiSession,
  type InteractiveSessionHandle,
} from "./interactive.js";
import * as pi from "./pi-durable.js";

test("submits non-image file attachments with path prompt injection and clean transcript items", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "concord-files-"));
  const csvPath = join(storageDir, "report.csv");
  await writeFile(csvPath, "a,b\n1,2\n", "utf8");

  const config = {
    storageDir,
    worktreeDir: storageDir,
    model: "fixture",
    provider: "fixture",
  };
  const models = await pi.createConfiguredModelsWithStore(config);
  const faux = fauxProvider({
    provider: config.provider,
    models: [{ id: config.model, input: ["text"] }],
  });
  let seenPrompt = "";
  faux.setResponses([
    (ctx) => {
      const lastUser = [...ctx.messages]
        .reverse()
        .find((m) => m.role === "user");
      if (lastUser) {
        seenPrompt =
          typeof lastUser.content === "string"
            ? lastUser.content
            : lastUser.content
                .filter((b) => b.type === "text")
                .map((b) => b.text)
                .join("\n");
      }
      return fauxAssistantMessage("Read your CSV");
    },
    fauxAssistantMessage("Got your file-only message"),
  ]);
  models.models.setProvider(faux.provider);
  const providerSpy = vi
    .spyOn(pi, "createConfiguredModelsWithStore")
    .mockResolvedValue(models);

  const fileId = "12345678-1234-4123-8123-123456789abc-csv";
  let session: InteractiveSessionHandle | undefined;
  try {
    session = await openInteractivePiSession(config);
    await session.submit(
      "Analyze this CSV",
      "follow-up",
      { id: "user-1", name: "Ada Lovelace", email: "ada@example.com" },
      undefined,
      undefined,
      [
        {
          id: fileId,
          name: "report.csv",
          mimeType: "text/csv",
          sizeBytes: 8,
          diskPath: csvPath,
        },
      ],
    );

    await vi.waitFor(async () => {
      const view = await session!.snapshot();
      expect(view.busy).toBe(false);
      expect(
        view.items.some(
          (i) => i.kind === "assistant" && i.text.includes("Read your CSV"),
        ),
      ).toBe(true);
    });

    expect(seenPrompt).toContain("Analyze this CSV");
    expect(seenPrompt).toContain(
      formatAttachedFilePromptLine({
        id: fileId,
        name: "report.csv",
        mimeType: "text/csv",
        sizeBytes: 8,
        diskPath: csvPath,
      }),
    );

    await session.submit("", "follow-up", "user-1", undefined, undefined, [
      {
        id: fileId,
        name: "report.csv",
        mimeType: "text/csv",
        sizeBytes: 8,
        diskPath: csvPath,
      },
    ]);

    await vi.waitFor(async () => {
      const view = await session!.snapshot();
      expect(view.busy).toBe(false);
      expect(
        view.items.some(
          (i) =>
            i.kind === "assistant" &&
            i.text.includes("Got your file-only message"),
        ),
      ).toBe(true);
    });

    const view = await session.snapshot();
    const userItems = view.items.filter((i) => i.kind === "user");
    expect(userItems).toHaveLength(2);

    expect(userItems[0]!.text).toBe("Analyze this CSV");
    expect(userItems[0]!.attachments).toEqual([
      {
        id: fileId,
        name: "report.csv",
        mimeType: "text/csv",
        sizeBytes: 8,
      },
    ]);

    expect(userItems[1]!.text).toBe("");
    expect(userItems[1]!.attachments).toEqual([
      {
        id: fileId,
        name: "report.csv",
        mimeType: "text/csv",
        sizeBytes: 8,
      },
    ]);
  } finally {
    await session?.close();
    providerSpy.mockRestore();
    await rm(storageDir, { recursive: true, force: true });
  }
});
