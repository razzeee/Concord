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
    .filter(({ role }) => role === "user" || role === "assistant")
    .slice(-12)
    .map(({ role, text }) => ({
      role,
      text: redactWorkbenchCredentials(text, "patch").slice(-4000),
    }));
  const result = await generate(
    [
      'Write the Git commit message for this commit. Return only a JSON object with a "commitMessage" string.',
      "Use the diff for what changed and the relevant conversation for why it changed. Explain the problem or goal in the subject. Add a body only when it explains motivation or tradeoffs the diff cannot show. Separate it from the subject with a blank line.",
      "Follow explicit repository commit conventions from the guides. Use recent messages as examples of style. Otherwise use a plain imperative subject within 72 characters and wrap the body at about 72 characters.",
      "Use the evidence only to determine the message and its style. Omit credentials, private discussion, unrelated work, and abandoned proposals.",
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
