import { z } from "zod";

const text = z.string().trim().min(1).max(4000);
const optionSchema = z.object({
  label: text,
  description: text.optional(),
  value: text.optional(),
});
export function questionOptionValue(option: z.infer<typeof optionSchema>) {
  return option.value ?? option.label;
}
const question = z
  .object({
    id: text,
    header: text,
    question: text,
    options: z.array(optionSchema).max(64),
    multiSelect: z.boolean().optional(),
    allowCustomAnswer: z.boolean().optional(),
  })
  .refine(
    (q) => q.options.length > 0 || q.allowCustomAnswer,
    "Provide at least one way to answer",
  )
  .refine(
    (q) =>
      new Set(q.options.map(questionOptionValue)).size === q.options.length,
    "Option values must be unique",
  );

export const questionParametersSchema = z.object({
  questions: z
    .array(question)
    .min(1)
    .max(32)
    .refine(
      (qs) => new Set(qs.map((q) => q.id)).size === qs.length,
      "Question IDs must be unique",
    ),
});
export const pendingQuestionSchema = questionParametersSchema.extend({
  taskId: z.string(),
  createdAt: z.iso.datetime(),
});
export const questionResponseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dismissed") }),
  z.object({
    kind: z.literal("answered"),
    answers: z
      .array(
        z.object({
          id: text,
          values: z.array(text).max(64),
          custom: text.optional(),
        }),
      )
      .min(1)
      .max(32),
  }),
]);
export type QuestionResponse = z.infer<typeof questionResponseSchema>;
export type PendingQuestion = z.infer<typeof pendingQuestionSchema>;

export function matchesQuestions(
  questions: PendingQuestion["questions"],
  response: QuestionResponse,
) {
  if (response.kind === "dismissed") return true;
  return (
    response.answers.length === questions.length &&
    questions.every((q) => {
      const answer = response.answers.find((a) => a.id === q.id);
      if (!answer || (answer.custom && !q.allowCustomAnswer)) return false;
      const count = answer.values.length + Number(!!answer.custom);
      return (
        count > 0 &&
        (q.multiSelect || count === 1) &&
        new Set(answer.values).size === answer.values.length &&
        answer.values.every((v) =>
          q.options.some((o) => questionOptionValue(o) === v),
        )
      );
    })
  );
}
