import { describe, expect, it } from "vitest";
import {
  isAgentsTab,
  isUuid,
  mapLegacyWorkspaceRedirect,
} from "./workspace-route";

describe("mapLegacyWorkspaceRedirect", () => {
  it("redirects workspace root", () => {
    expect(mapLegacyWorkspaceRedirect("acme", "", "", "")).toBe("/acme");
  });

  it("flattens legacy module routes", () => {
    expect(
      mapLegacyWorkspaceRedirect("acme", "modules/product", "?q=checkout", ""),
    ).toBe("/acme/product?q=checkout");
    expect(mapLegacyWorkspaceRedirect("acme", "modules/design", "", "")).toBe(
      "/acme/design",
    );
    expect(
      mapLegacyWorkspaceRedirect("acme", "modules/delivery", "?pr=4", ""),
    ).toBe("/acme/delivery?pr=4");
  });

  it("moves artifact and code file paths into path segments", () => {
    expect(
      mapLegacyWorkspaceRedirect(
        "acme",
        "artifact",
        "?path=context/product/stories/checkout.md&revision=0123456789abcdef0123456789abcdef01234567&product=true",
        "#acceptance-criteria",
      ),
    ).toBe(
      "/acme/artifacts/context/product/stories/checkout.md?product=true&rev=0123456789abcdef0123456789abcdef01234567#acceptance-criteria",
    );
    expect(
      mapLegacyWorkspaceRedirect(
        "acme",
        "code/file",
        "?path=src/index.ts&revision=0123456789abcdef0123456789abcdef01234567",
        "#L42",
      ),
    ).toBe(
      "/acme/code/src/index.ts?rev=0123456789abcdef0123456789abcdef01234567#L42",
    );
  });

  it("maps legacy agentsview route to agents usage tab", () => {
    expect(mapLegacyWorkspaceRedirect("acme", "agentsview", "", "")).toBe(
      "/acme/agents?tab=usage",
    );
  });

  it("maps workbench thread query to path segment", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(
      mapLegacyWorkspaceRedirect("acme", "workbench", `?thread=${id}`, ""),
    ).toBe(`/acme/workbench/${id}`);
    expect(mapLegacyWorkspaceRedirect("acme", "workbench", "", "")).toBe(
      "/acme/workbench",
    );
  });

  it("preserves other subpaths directly under the workspace slug", () => {
    expect(mapLegacyWorkspaceRedirect("acme", "members", "", "")).toBe(
      "/acme/members",
    );
    expect(mapLegacyWorkspaceRedirect("acme", "drafts/new", "", "")).toBe(
      "/acme/drafts/new",
    );
  });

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
