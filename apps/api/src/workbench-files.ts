import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { withThreadMutation } from "./workbench-thread-lock.js";
import { workbenchTextPage } from "./workbench-text.js";
import { idSchema, workbenchAttachmentIdSchema } from "@werkli/contracts";
import { Readable } from "node:stream";
import {
  claimPendingWorkbenchAttachments,
  pendingAttachment,
  setReportSharing,
  resolveClaimedWorkbenchAttachment,
  finalizeWorkbenchAttachments,
  storePendingWorkbenchAttachment,
} from "./workbench-attachments.js";
import { z } from "zod";
import { createHash } from "node:crypto";

import {
  reportRequest,
  reportType,
  storedReport,
  reportFallback,
} from "./workbench-reports.js";
function checkSize(text: string) {
  if (Buffer.byteLength(text) > 256000)
    throw new Error("Split this file into smaller sections.");
}

export async function readStoredReport(
  file: {
    mimeType: string;
    sizeBytes: number;
    diskPath: string;
  } | null,
) {
  if (
    !file ||
    ![reportType, "application/vnd.concord.report+json"].includes(
      file.mimeType,
    ) ||
    file.sizeBytes > 256000
  )
    return null;
  const text = await readFile(file.diskPath, "utf8").catch(() => null);
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const report = storedReport.safeParse(value);
  if (!report.success) return null;
  return {
    digest: createHash("sha256").update(text).digest("hex"),
    data: report.data,
  };
}

export async function readReportPage(
  thread: { id: string; storagePath: string },
  attachmentId: string,
  offset: number,
) {
  const report = await readStoredReport(
    await resolveClaimedWorkbenchAttachment(thread.storagePath, attachmentId),
  );
  if (!report || report.data.threadId !== thread.id) return null;
  return {
    digest: report.digest,
    ...workbenchTextPage(reportFallback(report.data), offset),
  };
}

async function saveReport(
  {
    actorId,
    workspaceId,
    webOrigin,
    target,
  }: {
    actorId: string;
    workspaceId: string;
    webOrigin: string;
    target: { id: string; storagePath: string };
  },
  input: {
    report: z.infer<typeof storedReport>;
    shareDigest: string | undefined;
    previewId: string | undefined;
    textOffset: number;
  },
) {
  const text = JSON.stringify(input.report);
  checkSize(text);
  const digest = createHash("sha256").update(text).digest("hex");
  const fallback = reportFallback(input.report);
  const offset = input.textOffset;
  const page = workbenchTextPage(fallback, offset);
  if (offset) return page;
  const preview = input.previewId
    ? await pendingAttachment(target.storagePath, input.previewId)
    : null;
  if (
    input.shareDigest &&
    (!preview ||
      preview.reportOwner !== actorId ||
      input.shareDigest !== digest ||
      (await readFile(preview.diskPath, "utf8")) !== text)
  )
    throw new Error("Preview this report before sharing.");
  const stored =
    (input.shareDigest ? preview : null) ??
    (await storePendingWorkbenchAttachment({
      reportOwner: actorId,
      storagePath: target.storagePath,
      fileName: "report.json",
      mimeType: reportType,
      stream: Readable.from([Buffer.from(text)]),
    }));
  const url = new URL(
    `/api/workspaces/${workspaceId}/workbench/threads/${target.id}/attachments/${stored.id}`,
    webOrigin,
  );
  if (input.shareDigest !== digest)
    return {
      preview: true,
      previewId: stored.id,
      digest,
      previewUrl: `${url.href}?preview=1`,
      ...page,
    };
  const key = `${actorId}.${crypto.randomUUID()}`;
  await claimPendingWorkbenchAttachments(
    target.storagePath,
    [stored.id],
    key,
    undefined,
    actorId,
  );
  await finalizeWorkbenchAttachments(target.storagePath, [stored.id], key);
  return {
    attachmentId: stored.id,
    sharingVersion: 0,
    summary: input.report.summary,
    ...page,
    url: url.href,
  };
}

const prepareAttachment = z.strictObject({
  threadId: idSchema,
  fileName: z.string().min(1).max(120),
  text: z.string().min(1).max(100000),
});
const copyAttachment = z.strictObject({
  threadId: idSchema,
  sourceThreadId: idSchema,
  attachmentId: workbenchAttachmentIdSchema,
});

const sharing = z.strictObject({
  attachmentId: workbenchAttachmentIdSchema,
  shared: z.boolean(),
  sharingVersion: z.int().nonnegative(),
});
export const fileTools = [
  {
    name: "set_report_sharing",
    description:
      "Disable or restore your report link. Pass the last sharingVersion and set shared to false to disable it. On conflict, review the current state before retrying.",
    inputSchema: z.toJSONSchema(sharing),
  },
  {
    name: "render_html_report",
    description:
      "Open previewUrl to review a private report. For more text, repeat with nextTextOffset as textOffset. To share, omit textOffset and repeat with previewId and the digest as shareDigest.",
    inputSchema: z.toJSONSchema(reportRequest),
  },
  {
    name: "prepare_workbench_attachment",
    description:
      "Upload a generated text file to a thread. Pass its id in attachmentIds to send_workbench_message.",
    inputSchema: z.toJSONSchema(prepareAttachment),
  },
  {
    name: "copy_workbench_attachment",
    description:
      "Copy a readable attachment into another thread. Send the returned id with send_workbench_message.",
    inputSchema: z.toJSONSchema(copyAttachment),
  },
];
export async function prepareWorkbenchFile(
  name: string,
  args: Record<string, unknown>,
  context: {
    actorId: string;
    workspaceId: string;
    threadId: string;
    webOrigin: string;
  },
  load: (
    id: string,
    writable: boolean,
  ) => Promise<{ id: string; storagePath: string }>,
) {
  if (name === "set_report_sharing") {
    const { attachmentId, shared, sharingVersion } = sharing.parse(args);
    const target = await load(context.threadId, true);
    return withThreadMutation(target.id, () =>
      setReportSharing(
        target.storagePath,
        attachmentId,
        context.actorId,
        shared,
        sharingVersion,
      ),
    );
  }
  if (name === "render_html_report") {
    const { shareDigest, textOffset, previewId, ...report } =
      reportRequest.parse(args);
    const target = await load(context.threadId, true);
    return saveReport(
      { ...context, target },
      {
        shareDigest,
        previewId,
        textOffset: textOffset ?? 0,
        report: storedReport.parse({
          ...report,
          version: 1,
          authorId: context.actorId,
          threadId: target.id,
        }),
      },
    );
  }
  if (name === "prepare_workbench_attachment") {
    const input = prepareAttachment.parse(args);
    const target = await load(input.threadId, true);
    checkSize(input.text);
    return storePendingWorkbenchAttachment({
      storagePath: target.storagePath,
      fileName: input.fileName,
      mimeType: "text/plain",
      stream: Readable.from([Buffer.from(input.text)]),
    });
  }
  const input = copyAttachment.parse(args);
  const target = await load(input.threadId, true);
  const origin = await load(input.sourceThreadId, false);
  const file = await resolveClaimedWorkbenchAttachment(
    origin.storagePath,
    input.attachmentId,
  );
  if (!file) return null;
  return storePendingWorkbenchAttachment({
    source: {
      threadId: origin.id,
      attachmentId: input.attachmentId,
      actorId: context.actorId,
    },
    storagePath: target.storagePath,
    fileName: file.name,
    mimeType: file.mimeType,
    stream: createReadStream(file.diskPath),
  });
}
