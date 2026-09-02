import { describe, expect, it } from "vitest";
import { createWorkspaceSchema } from "./index.js";

describe("workspace contract", () => {
  it("requires the core capability", () => {
    const result = createWorkspaceSchema.safeParse({
      name: "Concord",
      slug: "concord",
      capabilities: ["product"],
    });
    expect(result.success).toBe(false);
  });
});
