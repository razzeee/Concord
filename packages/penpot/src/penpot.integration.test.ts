import { describe, expect, it } from "vitest";
import { createPenpotProvider } from "./index.js";

const url = process.env.PENPOT_TEST_URL;
const token = process.env.PENPOT_TEST_TOKEN;
const fileId = process.env.PENPOT_TEST_FILE_ID;
const integration = url && token && fileId ? describe : describe.skip;

integration("disposable Penpot 2.17.2 deployment", () => {
  it("reads the actual profile, current file, history and stable historical content", async () => {
    const provider = createPenpotProvider(url!, token!);
    const profile = await provider.testConnection();
    expect(profile.id).not.toBe("00000000-0000-0000-0000-000000000000");
    expect(typeof profile.name).toBe("string");
    const current = await provider.readFile(fileId!);
    expect(current.fileId).toBe(fileId);
    expect(current.revision).toBe(current.document.revn);
    expect(current.version).toBe(current.document.vern);
    expect(current.document.data).toBeTruthy();
    const history = await provider.listSnapshots(fileId!);
    expect(
      history.length,
      "The disposable test file must have at least one saved version",
    ).toBeGreaterThan(0);
    const saved = history[0]!;
    const first = await provider.readSnapshot(fileId!, saved.id);
    const second = await provider.readSnapshot(fileId!, saved.id);
    expect(first.revision).toBe(saved.revision);
    expect(first.document.revn).toBe(saved.revision);
    expect(first.version).toBe(0);
    expect(second.checksum).toBe(first.checksum);
  }, 90_000);
});
