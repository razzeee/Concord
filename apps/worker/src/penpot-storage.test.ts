import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createPenpotDocumentStorage } from "./penpot-storage.js";

test("concurrent imports retain one complete document and leave no temporary files", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-documents-"));
  try {
    const storage = await createPenpotDocumentStorage({ CONCORD_ARTIFACT_DIR: root });
    const key = "penpot/test.json";
    await Promise.all([storage.put(key, "first"), storage.put(key, "second")]);
    const retained = await readFile(join(root, key), "utf8");
    expect(["first", "second"]).toContain(retained);
    await storage.put(key, "replacement");
    expect(await readFile(join(root, key), "utf8")).toBe(retained);
    expect(await readdir(join(root, "penpot"))).toEqual(["test.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unusable artifact directory fails at write time", async () => {
  const root = await mkdtemp(join(tmpdir(), "concord-documents-"));
  try {
    const file = join(root, "file");
    await writeFile(file, "");
    const storage = await createPenpotDocumentStorage({ CONCORD_ARTIFACT_DIR: file });
    await expect(storage.put("penpot/test.json", "{}")).rejects.toThrow("Penpot snapshot document could not be stored");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
