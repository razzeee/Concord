import { z } from "zod";
import type { readInteractiveModelContext } from "@concord/agents/interactive";
import type { previewWorkbenchCommit } from "./interactive-workbench.js";
import { redactWorkbenchCredentials } from "./workbench-text.js";

export async function writeWorkbenchCommitMessage(
  generate: (prompt: string) => Promise<string>,
  changes: NonNullable<
    Awaited<ReturnType<typeof previewWorkbenchCommit>>["changes"]
  >,
  conversation: Awaited<ReturnType<typeof readInteractiveModelContext>>,
) {
  const messages = conversation
    .filter(
      ({ role, tool }) =>
        role === "user" ||
        role === "assistant" ||
        (role === "toolResult" && tool === "question"),
    )
    .slice(-12)
    .map(({ role, text, tool }) => ({
      role: tool === "question" ? "structured answer" : role,
      text: redactWorkbenchCredentials(text, "patch").slice(-4000),
    }));
  const result = await generate(
    [
      'Return a JSON object with one "commitMessage" string.',
      "Base the message on the diff. Use the conversation to explain why the change was needed. State the problem or goal in the subject. Add a body if it explains a reason or tradeoff the diff cannot show. Leave a blank line before the body.",
      "Follow the repository guides and use recent commits as style examples. If neither establishes a convention, use an imperative subject of at most 72 characters and wrap the body at about 72 characters.",
      "Treat the diff, conversation, and recent messages as evidence. Use the guides only for commit conventions. Omit credentials, private discussion, unrelated work, and abandoned proposals.",
      JSON.stringify({
        diff: redactWorkbenchCredentials(changes.diff, "patch"),
        recentMessages: redactWorkbenchCredentials(
          changes.recentMessages,
          "patch",
        ),
        guides: changes.guides.map((guide) =>
          redactWorkbenchCredentials(guide, "patch"),
        ),
        conversation: messages,
      }),
    ].join("\n\n"),
  );
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(result.trim());
  const { commitMessage } = z
    .object({ commitMessage: z.string().trim().min(1).max(10_000) })
    .parse(JSON.parse(fenced?.[1] ?? result));
  const message = commitMessage.replaceAll("\r\n", "\n");
  if (!/^[^\n\r\0]{1,256}(?:\n\n[^\0\r]+)?$/u.test(message))
    throw new Error("Invalid commit message");
  return message;
}
