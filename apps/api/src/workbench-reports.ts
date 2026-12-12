import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { withThreadMutation } from "./workbench-thread-lock.js";
import { idSchema, workbenchAttachmentIdSchema } from "@concord/contracts";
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

const controls = `for(const table of document.querySelectorAll("table")){
  const body=table.tBodies[0];
  const filter=document.createElement("input");
  filter.type="search";
  filter.placeholder="Filter rows";
  filter.setAttribute("aria-label","Filter rows");
  filter.oninput=()=>{
    for(const row of body.rows)row.hidden=!row.textContent.toLowerCase().includes(filter.value.toLowerCase());
  };
  table.before(filter);
  for(const cell of table.tHead.rows[0].cells){
    const button=document.createElement("button");
    const title=cell.textContent;
    button.textContent=title;
    cell.replaceChildren(button);
    button.onclick=()=>{
      const direction=cell.ariaSort==="ascending"?-1:1;
      for(const heading of table.tHead.rows[0].cells){
        heading.removeAttribute("aria-sort");
        heading.firstChild.textContent=heading.firstChild.title;
      }
      cell.ariaSort=direction===1?"ascending":"descending";
      button.textContent=title+(direction===1?" ↑":" ↓");
      body.append(...Array.from(body.rows).sort((a,b)=>direction*a.cells[cell.cellIndex].textContent.localeCompare(b.cells[cell.cellIndex].textContent,undefined,{numeric:true})));
    };
    button.title=title;
  }
}`;
export const reportPolicy = `sandbox allow-scripts; default-src 'none'; frame-src about:; script-src 'sha256-${createHash("sha256").update(controls).digest("base64")}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export const reportType = "application/vnd.concord.report+json";
export const reportInput = z.strictObject({
  sources: z
    .array(z.url({ protocol: /^https?$/ }).max(2048))
    .max(20)
    .optional(),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(4000),
  sections: z
    .array(
      z.strictObject({
        heading: z.string().min(1).max(200),
        text: z.string().max(8000),
        columns: z.array(z.string().max(80)).min(1).max(8).optional(),
        rows: z
          .array(z.array(z.string().max(500)).max(8))
          .max(100)
          .optional(),
      }),
    )
    .min(1)
    .max(20),
});
export const reportRequest = reportInput.extend({
  previewId: workbenchAttachmentIdSchema.optional(),
  textOffset: z.int().min(0).optional(),
  shareDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export const storedReport = reportInput.extend({
  version: z.literal(1),
  authorId: z.uuid(),
  threadId: z.uuid(),
});

export function reportFallback(report: z.infer<typeof reportInput>) {
  return [
    report.title,
    report.summary,
    ...report.sections.map((section) =>
      [
        section.heading,
        section.text,
        section.columns?.join(" | "),
        ...(section.rows?.map((row) => row.join(" | ")) ?? []),
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    ...(report.sources ?? []),
  ].join("\n\n");
}

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function reportFrame(input: z.infer<typeof storedReport>) {
  const document = escape(renderReport(input)).replaceAll('"', "&quot;");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(input.title)}</title><style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style><iframe title="Workbench report" sandbox="allow-scripts" srcdoc="${document}"></iframe></html>`;
}

export function renderReport(input: unknown) {
  const { title, summary, sections, sources } = storedReport.parse(input);
  const content = sections
    .map(({ heading, text, columns, rows }) => {
      const table = columns
        ? `<div><table><thead><tr>${columns.map((c) => `<th scope="col">${escape(c)}</th>`).join("")}</tr></thead><tbody>${(rows ?? []).map((row) => `<tr>${columns.map((_, i) => `<td>${escape(row[i] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
        : "";
      return `<details open><summary>${escape(heading)}</summary><p>${escape(text)}</p>${table}</details>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<style>:root{color-scheme:light dark}body{max-width:60rem;margin:auto;padding:clamp(1rem,5vw,4rem);font:1rem/1.55 system-ui;overflow-wrap:anywhere}h1{line-height:1.15}p{white-space:pre-wrap}details{padding-block:1.25rem;border-top:1px solid GrayText}summary{cursor:pointer;font-weight:650;font-size:1.15rem}div{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:.5rem;text-align:start;border-bottom:1px solid GrayText;min-width:6rem}th{background:ButtonFace}</style>
<style>button,input{font:inherit;color:inherit}button{border:none;background:none;cursor:pointer;font-weight:bold;padding:0;text-align:start}input{padding:.35rem .5rem;margin-block-end:.5rem;max-width:100%}th{background:color-mix(in srgb,CanvasText 10%,Canvas)}</style>
<main><h1>${escape(title)}</h1><p>${escape(summary)}</p>${content}${sources?.length ? `<h2>Sources</h2><p>${sources.map(escape).join("\n")}</p>` : ""}</main><script>${controls}</script></html>`;
}

async function saveWorkbenchFile(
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
  input:
    | {
        report: z.infer<typeof storedReport>;
        shareDigest: string | undefined;
        previewId: string | undefined;
        textOffset: number;
      }
    | { fileName: string; text: string },
) {
  const report = "report" in input;
  const text = report ? JSON.stringify(input.report) : input.text;
  if (Buffer.byteLength(text) > 256000)
    throw new Error("Split this file into smaller sections.");
  const digest = createHash("sha256").update(text).digest("hex");
  const fallback = report ? reportFallback(input.report) : "";
  const offset = report ? input.textOffset : 0;
  let end = Math.min(offset + 8000, fallback.length);
  while (
    end > offset &&
    Buffer.byteLength(JSON.stringify(fallback.slice(offset, end))) > 9000
  )
    end = offset + Math.floor((end - offset) / 2);
  if (end < fallback.length && /[\uD800-\uDBFF]/.test(fallback.charAt(end - 1)))
    end--;
  const page = {
    text: fallback.slice(offset, end),
    ...(end < fallback.length ? { nextTextOffset: end } : {}),
  };
  if (offset) return page;
  const preview =
    report && input.previewId
      ? await pendingAttachment(target.storagePath, input.previewId)
      : null;
  if (
    report &&
    input.shareDigest &&
    (!preview ||
      preview.reportOwner !== actorId ||
      input.shareDigest !== digest ||
      (await readFile(preview.diskPath, "utf8")) !== text)
  )
    throw new Error("Preview this report before sharing.");
  const stored =
    (report && input.shareDigest ? preview : null) ??
    (await storePendingWorkbenchAttachment({
      ...(report ? { reportOwner: actorId } : {}),
      storagePath: target.storagePath,
      fileName: report ? "report.json" : input.fileName,
      mimeType: report ? reportType : "text/plain",
      stream: Readable.from([Buffer.from(text)]),
    }));
  if (!report) return stored;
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
});
export const fileTools = [
  {
    name: "set_report_sharing",
    description:
      "Disable or restore the shared link to a report you created in this thread. Set shared to false to disable it.",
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
    const { attachmentId, shared } = sharing.parse(args);
    const target = await load(context.threadId, true);
    return withThreadMutation(target.id, () =>
      setReportSharing(
        target.storagePath,
        attachmentId,
        context.actorId,
        shared,
      ),
    );
  }
  if (name === "render_html_report") {
    const { shareDigest, textOffset, previewId, ...report } =
      reportRequest.parse(args);
    const target = await load(context.threadId, true);
    return saveWorkbenchFile(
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
    return saveWorkbenchFile({ ...context, target }, input);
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
