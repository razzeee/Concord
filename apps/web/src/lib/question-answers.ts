import type { QuestionResponse } from "@concord/contracts";

export type QuestionAnswer = Extract<
  QuestionResponse,
  { kind: "answered" }
>["answers"][number];

export function selectOption(
  answer: QuestionAnswer,
  value: string,
  multiple = false,
): QuestionAnswer {
  if (!multiple) return { id: answer.id, values: [value] };
  const values = answer.values.includes(value)
    ? answer.values.filter((v) => v !== value)
    : [...answer.values, value];
  return { ...answer, values };
}
