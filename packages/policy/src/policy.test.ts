import { describe, expect, test } from "vitest";
import type {
  Capability,
  OrganizationRole,
  WorkspaceAction,
  WorkspaceRole,
} from "@concord/contracts";
import {
  canChangeOrganizationRole,
  decideAnalysisRead,
  decideContextPublication,
  decideSystemAction,
  decideWorkspaceAction,
  getRolesAllowingAction,
  getWorkspaceActions,
} from "./index.js";

const expectedActions: Record<WorkspaceRole, WorkspaceAction[]> = {
  admin: [
    "workspace.view",
    "workspace.setup",
    "members.manage",
    "repositories.manage",
    "product.use",
    "design.use",
    "delivery.use",
    "engineering.use",
    "reviews.manage",
    "schedules.manage",
  ],
  product_owner: ["workspace.view", "product.use", "schedules.manage"],
  designer: ["workspace.view", "design.use", "schedules.manage"],
  engineer: [
    "workspace.view",
    "delivery.use",
    "engineering.use",
    "reviews.manage",
    "schedules.manage",
  ],
  viewer: ["workspace.view"],
};

const profiles: [Capability[]][] = [
  [["core"]],
  [["core", "product"]],
  [["core", "design"]],
  [["core", "delivery"]],
  [["core", "product", "design", "delivery"]],
];

const requiredCapabilities: Partial<Record<WorkspaceAction, Capability>> = {
  "product.use": "product",
  "design.use": "design",
  "delivery.use": "delivery",
};

describe("organization role changes", () => {
  const assignable = ["admin", "member", null] as const;

  test.each([
    ["owner", []],
    ["admin", assignable],
    ["member", assignable],
    [null, assignable],
  ] as const)("checks who can change the role %s", (current, adminTargets) => {
    const roles = ["owner", ...assignable] as const;
    const allowed = (actor: OrganizationRole) =>
      roles.filter((next) => canChangeOrganizationRole(actor, current, next));
    expect(allowed("admin")).toEqual(adminTargets);
    expect(allowed("owner")).toEqual(roles);
    expect(allowed("member")).toEqual([]);
  });
});

describe("workspace policy", () => {
  test("combines role grants without duplicating actions or enabling disabled capabilities", () => {
    expect(
      getWorkspaceActions(
        ["designer", "product_owner"],
        ["core", "product", "design"],
      ),
    ).toEqual([
      "workspace.view",
      "design.use",
      "schedules.manage",
      "product.use",
    ]);
    expect(
      decideWorkspaceAction(
        ["designer", "product_owner"],
        ["core"],
        "design.use",
      ).reason,
    ).toBe("capability_disabled");
  });

  test("requires the action capability after the role grant", () => {
    expect(decideWorkspaceAction(["admin"], ["core"], "product.use")).toEqual({
      outcome: "deny",
      reason: "capability_disabled",
    });
    expect(decideWorkspaceAction(["viewer"], ["core"], "product.use")).toEqual({
      outcome: "deny",
      reason: "role_forbidden",
    });
  });

  test.each(profiles)(
    "applies every role grant to capability profile %j",
    (capabilities) => {
      for (const [role, roleActions] of Object.entries(expectedActions) as [
        WorkspaceRole,
        WorkspaceAction[],
      ][]) {
        const expected = roleActions.filter((action) => {
          const required = requiredCapabilities[action];
          return !required || capabilities.includes(required);
        });
        expect(getWorkspaceActions([role], capabilities), role).toEqual(
          expected,
        );
      }
    },
  );

  test("grants system operation only to administrators", () => {
    expect(decideSystemAction(true, "system.operate")).toEqual({
      outcome: "allow",
    });
    expect(decideSystemAction(false, "system.operate")).toEqual({
      outcome: "deny",
      reason: "role_forbidden",
    });
  });

  test("derives reviewer roles from the policy action map", () => {
    expect(getRolesAllowingAction("reviews.manage")).toEqual([
      "admin",
      "engineer",
    ]);
  });

  test("routes context publication through Git forge review when workspace policy requires it", () => {
    expect(decideContextPublication("direct")).toEqual({ outcome: "allow" });
    expect(decideContextPublication("forge_review")).toEqual({
      outcome: "approval_required",
    });
  });

  test("restricts archived workspaces to view and admin setup actions", () => {
    const capabilities: Capability[] = [
      "core",
      "product",
      "design",
      "delivery",
    ];
    expect(getWorkspaceActions(["admin"], capabilities, true)).toEqual([
      "workspace.view",
      "workspace.setup",
    ]);
    expect(getWorkspaceActions(["engineer"], capabilities, true)).toEqual([
      "workspace.view",
    ]);
    expect(getWorkspaceActions(["viewer"], capabilities, true)).toEqual([
      "workspace.view",
    ]);
    expect(
      decideWorkspaceAction(["admin"], capabilities, "product.use", true),
    ).toEqual({ outcome: "deny", reason: "workspace_archived" });
    expect(
      decideWorkspaceAction(["admin"], capabilities, "members.manage", true),
    ).toEqual({ outcome: "deny", reason: "workspace_archived" });
    expect(
      decideWorkspaceAction(
        ["admin"],
        capabilities,
        "repositories.manage",
        true,
      ),
    ).toEqual({ outcome: "deny", reason: "workspace_archived" });
    expect(
      decideWorkspaceAction(["viewer"], capabilities, "workspace.setup", true),
    ).toEqual({ outcome: "deny", reason: "role_forbidden" });
    expect(
      decideWorkspaceAction(null, capabilities, "workspace.view", true),
    ).toEqual({ outcome: "deny", reason: "membership_required" });
    expect(
      decideWorkspaceAction(["admin"], capabilities, "schedules.manage", true),
    ).toEqual({ outcome: "deny", reason: "workspace_archived" });
    expect(
      decideWorkspaceAction(
        ["product_owner"],
        capabilities,
        "schedules.manage",
        true,
      ),
    ).toEqual({ outcome: "deny", reason: "workspace_archived" });
    expect(
      decideWorkspaceAction(
        ["viewer"],
        capabilities,
        "schedules.manage",
        false,
      ),
    ).toEqual({ outcome: "deny", reason: "role_forbidden" });
  });

  test("allows admins and engineers to read analysis history even on archived workspaces", () => {
    expect(decideAnalysisRead(["admin"], ["core"])).toEqual({
      outcome: "allow",
    });
    expect(decideAnalysisRead(["engineer"], ["core"])).toEqual({
      outcome: "allow",
    });
    expect(decideAnalysisRead(["viewer"], ["core"])).toEqual({
      outcome: "deny",
      reason: "role_forbidden",
    });
    expect(decideAnalysisRead(null, ["core"])).toEqual({
      outcome: "deny",
      reason: "membership_required",
    });
  });
});
