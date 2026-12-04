import { expect, test } from "vitest";
import { selectOption } from "./question-answers";

test("single selection replaces a custom answer; multiple selection retains it when toggling", () => {
  const answer = { id: "scope", values: ["books"], custom: "gifts" };
  expect(selectOption(answer, "food")).toEqual({
    id: "scope",
    values: ["food"],
  });
  const both = selectOption(answer, "food", true);
  expect(both).toEqual({ ...answer, values: ["books", "food"] });
  expect(selectOption(both, "food", true)).toEqual(answer);
});
