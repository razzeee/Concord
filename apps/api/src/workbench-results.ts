import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { link, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { InteractiveMcpTool } from "@concord/agents/interactive";
import { idSchema } from "@concord/contracts";
import type { interactiveThreads } from "@concord/database";
import { z } from "zod";
import { hasWaitJournal, requireWaitJournal } from "./workbench-followups.js";

const fieldName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
  .refine((name) => !Object.hasOwn(Object.prototype, name));
const field = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("object"),
    properties: z.record(fieldName, z.unknown()),
    required: z.array(fieldName).optional(),
    additionalProperties: z.literal(false).optional(),
  }),
  z.strictObject({ type: z.literal("array"), items: z.unknown() }),
  z.strictObject({
    type: z.literal("string"),
    enum: z.array(z.string()).min(1).optional(),
  }),
  z.strictObject({ type: z.enum(["boolean", "integer", "number", "null"]) }),
]);

function validField(input: unknown, depth: number): boolean {
  if (depth > 8) return false;
  const parsed = field.safeParse(input);
  if (!parsed.success) return false;
  const node = parsed.data;
  if (node.type === "array") return validField(node.items, depth + 1);
  if (node.type !== "object") return true;
  return (
    !node.required?.some((key) => !Object.hasOwn(node.properties, key)) &&
    Object.values(node.properties).every((child) =>
      validField(child, depth + 1),
    )
  );
}

export const resultSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (schema) =>
      schema.type === "object" &&
      Buffer.byteLength(JSON.stringify(schema)) <= 8192 &&
      validField(schema, 1),
    "Use an object schema up to 8192 bytes and eight levels. Use properties, required, additionalProperties: false, array items, string enums or primitive types.",
  )
  .describe(
    "Optional JSON object schema for the final result. Use properties, required, additionalProperties: false, array items, string enums or primitive types.",
  );

const submission = z.strictObject({
  result: z.record(z.string(), z.unknown()),
  unresolvedWork: z
    .string()
    .max(1024)
    .optional()
    .describe(
      "If work remains, include the exact current report returned by the submission error.",
    ),
});
export const resultRequest = z.strictObject({ threadId: idSchema });
export const resultTools: InteractiveMcpTool[] = [
  {
    name: "submit_workbench_result",
    description:
      "Submit this thread's final JSON object. Correct any reported fields and retry. An accepted result is final.",
    replay: "safe",
    inputSchema: z.toJSONSchema(submission),
  },
  {
    name: "get_workbench_result",
    description:
      "Read the accepted JSON result of a child or Schedule Run by thread ID. A null result means the thread has not submitted a valid result yet.",
    replay: "safe",
    inputSchema: z.toJSONSchema(resultRequest),
  },
];

type Thread = typeof interactiveThreads.$inferSelect;
const resultPath = (thread: Thread) => join(thread.storagePath, "result.json");

export function awaitingResult(thread: Thread) {
  return (
    Boolean(thread.resultSchema) &&
    (!hasWaitJournal(thread.storagePath) || !existsSync(resultPath(thread)))
  );
}

export async function readResult(thread: Thread) {
  requireWaitJournal(thread.storagePath);
  try {
    const { actorId: _, ...accepted } = submission
      .extend({ actorId: idSchema })
      .parse(JSON.parse(await readFile(resultPath(thread), "utf8")));
    return accepted;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { result: null };
    throw error;
  }
}

export async function submitResult(
  thread: Thread,
  actorId: string,
  args: unknown,
  report: string | undefined,
) {
  const accepted = submission.parse(args);
  const { result } = accepted;
  if (Buffer.byteLength(JSON.stringify(result)) > 8192)
    return { error: "The result exceeds 8192 bytes." };
  const validated = z
    .fromJSONSchema(resultSchema.parse(thread.resultSchema))
    .safeParse(result);
  if (!validated.success)
    return {
      error: validated.error.issues
        .slice(0, 10)
        .map((issue) => `${issue.path.join(".") || "result"}: ${issue.message}`)
        .join("\n"),
    };
  requireWaitJournal(thread.storagePath);
  if (awaitingResult(thread) && report !== accepted.unresolvedWork)
    return {
      error: report
        ? `Report outstanding tasks by setting unresolvedWork to: ${report}`
        : "No unresolved work remains. Omit unresolvedWork.",
    };
  const temp = join(thread.storagePath, `${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify({ ...accepted, actorId }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    await link(temp, resultPath(thread));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
    if (!isDeepStrictEqual(await readResult(thread), accepted))
      return { error: "A different final result was already accepted." };
  } finally {
    await rm(temp, { force: true });
  }
  return accepted;
}
