import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readStoredReport } from "./workbench-files.js";
import { reportType } from "./workbench-reports.js";
import {
  claimPendingWorkbenchAttachments,
  deletePendingWorkbenchAttachment,
  finalizeWorkbenchAttachments,
  formatContentDispositionAttachment,
  resolveClaimedWorkbenchAttachment,
  rollbackClaimedWorkbenchAttachments,
  safeDownloadContentType,
  storePendingWorkbenchAttachment,
  sweepAllStalePendingWorkbenchAttachments,
  sweepStalePendingWorkbenchAttachments,
  WorkbenchAttachmentError,
} from "./workbench-attachments.js";

describe("workbench-attachments store", () => {
  const tempDirs: string[] = [];

  async function makeStorageDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "werkli-attachments-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads both generations of Workbench reports", async () => {
    const diskPath = join(await makeStorageDir(), "report.json");
    const data = {
      version: 1,
      authorId: crypto.randomUUID(),
      threadId: crypto.randomUUID(),
      title: "Review",
      summary: "Ready",
      sections: [{ heading: "Changes", text: "Updated the Story." }],
    };
    const text = JSON.stringify(data);
    await writeFile(diskPath, text);
    const file = { diskPath, sizeBytes: Buffer.byteLength(text) };
    expect(reportType).toBe("application/vnd.werkli.report+json");
    for (const mimeType of [reportType, "application/vnd.concord.report+json"])
      expect((await readStoredReport({ ...file, mimeType }))?.data).toEqual(
        data,
      );
    expect(
      await readStoredReport({ ...file, mimeType: "application/json" }),
    ).toBeNull();
  });

  it("rechecks source access when a copied file is sent", async () => {
    const storagePath = await makeStorageDir();
    const source = {
      threadId: crypto.randomUUID(),
      actorId: crypto.randomUUID(),
      attachmentId: `${crypto.randomUUID()}-txt`,
    };
    const file = await storePendingWorkbenchAttachment({
      storagePath,
      source,
      fileName: "notes.txt",
      stream: Readable.from(["notes"]),
    });
    const revoked = vi.fn(async () => false);
    await expect(
      claimPendingWorkbenchAttachments(
        storagePath,
        [file.id],
        "first",
        revoked,
      ),
    ).rejects.toThrow("expired");
    expect(revoked).toHaveBeenCalledWith(source);
    expect(
      await resolveClaimedWorkbenchAttachment(storagePath, file.id),
    ).toBeNull();
  });

  it("streams, claims, resolves, and rolls back attachments cleanly", async () => {
    const storagePath = await makeStorageDir();
    const uploaded = await storePendingWorkbenchAttachment({
      storagePath,
      stream: Readable.from([Buffer.from("col1,col2\n1,2\n")]),
      fileName: "vendor-report.csv",
      mimeType: "text/csv",
    });

    expect(uploaded.id).toMatch(/-csv$/);
    expect(uploaded.name).toBe("vendor-report.csv");
    expect(uploaded.mimeType).toBe("text/csv");
    expect(uploaded.sizeBytes).toBe(14);

    expect(
      await resolveClaimedWorkbenchAttachment(storagePath, uploaded.id),
    ).toBeNull();

    const claimed = await claimPendingWorkbenchAttachments(
      storagePath,
      [uploaded.id, uploaded.id],
      "first",
    );
    expect(
      await claimPendingWorkbenchAttachments(
        storagePath,
        [uploaded.id],
        "first",
      ),
    ).toEqual(claimed);
    await expect(
      claimPendingWorkbenchAttachments(storagePath, [uploaded.id], "other"),
    ).rejects.toMatchObject({ code: "attachment_not_found" });
    expect(claimed).toHaveLength(1);
    expect(await readFile(claimed[0]!.diskPath, "utf8")).toBe(
      "col1,col2\n1,2\n",
    );

    expect(
      await deletePendingWorkbenchAttachment(storagePath, uploaded.id),
    ).toBe(false);
    expect(existsSync(claimed[0]!.diskPath)).toBe(true);

    await rollbackClaimedWorkbenchAttachments(
      storagePath,
      [uploaded.id],
      "first",
    );
    expect(
      await resolveClaimedWorkbenchAttachment(storagePath, uploaded.id),
    ).toBeNull();
    const reclaimed = await claimPendingWorkbenchAttachments(
      storagePath,
      [uploaded.id],
      "other",
    );
    expect(reclaimed).toHaveLength(1);
    await finalizeWorkbenchAttachments(storagePath, [uploaded.id], "other");
    const resolved = await resolveClaimedWorkbenchAttachment(
      storagePath,
      uploaded.id,
    );
    expect(resolved?.name).toBe("vendor-report.csv");
    expect(resolved?.diskPath).toBe(reclaimed[0]!.diskPath);
  });

  it("rejects empty and oversize uploads and cleans up .part files", async () => {
    const storagePath = await makeStorageDir();
    await expect(
      storePendingWorkbenchAttachment({
        storagePath,
        stream: Readable.from([]),
        fileName: "empty.txt",
        mimeType: "text/plain",
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "empty_file",
    });

    await expect(
      storePendingWorkbenchAttachment({
        storagePath,
        stream: Readable.from([Buffer.alloc(2048, 0x61)]),
        fileName: "big.bin",
        mimeType: "application/octet-stream",
        maxBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(WorkbenchAttachmentError);

    const pendingDir = join(storagePath, "attachments", "pending");
    expect(existsSync(pendingDir)).toBe(true);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(pendingDir)).toEqual([]);
  });

  it("sweeps stale .part and pending files", async () => {
    const storagePath = await makeStorageDir();
    const uploaded = await storePendingWorkbenchAttachment({
      storagePath,
      stream: Readable.from([Buffer.from("hello")]),
      fileName: "note.txt",
      mimeType: "text/plain",
    });
    const pendingDir = join(storagePath, "attachments", "pending");
    const stalePart = join(pendingDir, "stale.part");
    await writeFile(stalePart, "partial");

    const now = Date.now();
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    await utimes(stalePart, twoHoursAgo, twoHoursAgo);

    const removedPart = await sweepStalePendingWorkbenchAttachments(
      storagePath,
      now,
    );
    expect(removedPart).toBe(1);
    expect(existsSync(stalePart)).toBe(false);
    expect(existsSync(join(pendingDir, `${uploaded.id}.txt`))).toBe(true);

    const removedPending = await sweepStalePendingWorkbenchAttachments(
      storagePath,
      now + 25 * 60 * 60 * 1000,
    );
    expect(removedPending).toBe(2);
  });

  it("sweeps stale pending uploads across workspaces and threads", async () => {
    const root = await makeStorageDir();
    const storagePath = join(root, "ws-1", "sessions", "thread-1");
    await storePendingWorkbenchAttachment({
      storagePath,
      stream: Readable.from([Buffer.from("stale")]),
      fileName: "old.txt",
      mimeType: "text/plain",
    });
    const removed = await sweepAllStalePendingWorkbenchAttachments(
      root,
      Date.now() + 25 * 60 * 60 * 1000,
    );
    expect(removed).toBe(2);
  });

  it("rejects expired uploads before the next sweep", async () => {
    const storagePath = await makeStorageDir();
    const uploaded = await storePendingWorkbenchAttachment({
      storagePath,
      stream: Readable.from(["hello"]),
      fileName: "note.txt",
    });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
      await expect(
        claimPendingWorkbenchAttachments(storagePath, [uploaded.id], "attempt"),
      ).rejects.toMatchObject({ code: "attachment_not_found" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires an interrupted reservation on retry without sweeping accepted files", async () => {
    const storagePath = await makeStorageDir();
    const upload = (name: string) =>
      storePendingWorkbenchAttachment({
        storagePath,
        stream: Readable.from([name]),
        fileName: `${name}.txt`,
      });
    const accepted = await upload("accepted");
    const interrupted = await upload("interrupted");
    const [durable] = await claimPendingWorkbenchAttachments(
      storagePath,
      [accepted.id],
      "accepted-request",
    );
    await claimPendingWorkbenchAttachments(
      storagePath,
      [interrupted.id],
      "interrupted-request",
    );

    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
      await expect(
        claimPendingWorkbenchAttachments(
          storagePath,
          [interrupted.id],
          "interrupted-request",
        ),
      ).rejects.toMatchObject({ code: "attachment_not_found" });
      expect(await sweepStalePendingWorkbenchAttachments(storagePath)).toBe(2);
      expect(
        await resolveClaimedWorkbenchAttachment(storagePath, interrupted.id),
      ).toBeNull();
      expect(await readFile(durable!.diskPath, "utf8")).toBe("accepted");
    } finally {
      vi.useRealTimers();
    }
  });

  it("forces unsafe MIME types to octet-stream and encodes Content-Disposition safely", () => {
    expect(safeDownloadContentType("text/html")).toBe(
      "application/octet-stream",
    );
    expect(safeDownloadContentType("image/svg+xml")).toBe(
      "application/octet-stream",
    );
    expect(safeDownloadContentType("application/pdf")).toBe("application/pdf");
    expect(safeDownloadContentType("text/csv")).toBe("text/csv");

    expect(formatContentDispositionAttachment('résumé "2026".pdf')).toBe(
      `attachment; filename="r_sum_ _2026_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%222026%22.pdf`,
    );
    expect(formatContentDispositionAttachment("draft\ud83d")).toContain(
      "filename*=UTF-8''draft%EF%BF%BD",
    );
  });
});
