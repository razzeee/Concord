import { z } from "zod";

const detail = z
  .string()
  .trim()
  .min(1)
  .max(350)
  .regex(/^[^\r\n\0]+$/);

export const implementationMismatches = z
  .array(
    z.object({
      kind: z.enum(["story", "design"]),
      source: detail,
      expected: detail,
      actual: detail,
      evidence: detail,
    }),
  )
  .max(10)
  .default([]);

export const mismatchInstructions =
  'Include "implementationMismatches":[{"kind":"story|design","source":"story criterion or Penpot element","expected":"what the source specifies","actual":"implemented behavior","evidence":"relevant facts or unresolved question"}] in the JSON. List up to 10 differences still present in the code. Do not infer intent. A story or design may need correction. Only describe a difference as an implementation override in the evidence if you can cite an explicit human decision to depart from the original intent. Keep each field to one line of at most 350 characters. Use [] for none. Do not repeat these entries in the prose.';

export function flagMismatches(
  text: string,
  mismatches: z.infer<typeof implementationMismatches>,
) {
  return [
    ...mismatches.map(
      ({ kind, source, expected, actual, evidence }) =>
        `${kind === "story" ? "Story" : "Design"} mismatch: ${source}. Specified: "${expected}". Implemented: "${actual}". ${evidence}`,
    ),
    text,
  ].join("\n\n");
}

export function reviewPullRequestBody(body: string) {
  if (body.length <= 2000) return body;
  const mismatches: string[] = [];
  const prose: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^(Story mismatch|Design mismatch|Implementation override):/.test(line))
      mismatches.push(line);
    else prose.push(line);
  }
  if (!mismatches.length) return body.slice(0, 2000);
  return `${mismatches.join("\n").slice(0, 15000)}\n${prose.join("\n").trimStart().slice(0, 2000)}`;
}
