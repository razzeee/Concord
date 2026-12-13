import { expect, test } from "vitest";
import { cn } from "./utils";

test("theme font sizes replace the component size without removing its color", () => {
  expect(cn("text-sm text-primary", "text-compact")).toBe(
    "text-primary text-compact",
  );
  expect(cn("text-body text-muted-foreground", "text-2xs")).toBe(
    "text-muted-foreground text-2xs",
  );
});
