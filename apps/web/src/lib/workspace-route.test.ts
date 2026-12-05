import { describe, expect, it } from "vitest";
import { isAgentsTab, isUuid } from "./workspace-route";

describe("workspace routes", () => {
  it("detects UUIDs accurately", () => {
    expect(isUuid("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isUuid("12")).toBe(false);
    expect(isUuid("acme")).toBe(false);
  });

  it("validates agents tab search values", () => {
    expect(isAgentsTab("usage")).toBe(true);
    expect(isAgentsTab("providers")).toBe(true);
    expect(isAgentsTab("invalid")).toBe(false);
    expect(isAgentsTab(undefined)).toBe(false);
  });
});
