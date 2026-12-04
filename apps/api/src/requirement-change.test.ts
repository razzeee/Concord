import { expect, test } from "vitest";
import { explainRequirementChange } from "./requirement-change.js";

test("limit scope follows the selected order and amount", () => {
  const total = "The limit is €20 across all purchases in one month.";
  const single = "The limit is €20 per purchase.";
  expect(explainRequirementChange(total, single)).toEqual({
    beforeExcerpt: total,
    afterExcerpt: single,
    explanation:
      "The €20 limit now applies separately per purchase. Previously it applied to the cumulative total across all purchases in one month.",
  });
  expect(
    explainRequirementChange(single, single.replace("20", "15")).explanation,
  ).toContain("from €20 per purchase to €15 per purchase");
});

test("conditional clauses keep their literal evidence without asserting an unconditional limit", () => {
  const before =
    "For disputed payments only:\nThe limit is $50 per refund.\nOther payments are excluded.";
  const after = before.replace(
    "per refund",
    "across all refunds on one payment",
  );
  expect(explainRequirementChange(before, after)).toEqual({
    beforeExcerpt: "The limit is $50 per refund.",
    afterExcerpt: "The limit is $50 across all refunds on one payment.",
    explanation: expect.stringContaining("needs human interpretation"),
  });
});

test("additions, removals and identical wording do not fabricate a counterpart", () => {
  const base = "Store the receipt.";
  const extended = `${base}\nRetain it for a year.`;
  expect(explainRequirementChange(base, extended)).toMatchObject({
    beforeExcerpt: "",
    afterExcerpt: "Retain it for a year.",
  });
  expect(explainRequirementChange(extended, base)).toMatchObject({
    beforeExcerpt: "Retain it for a year.",
    afterExcerpt: "",
  });
  expect(explainRequirementChange(base, base).explanation).toBe(
    "No requirement wording changed.",
  );
});
