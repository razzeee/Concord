import {
  capabilitySchema,
  workspaceActionSchema,
  workspaceRoleSchema,
  type WorkspaceAction,
} from "@concord/contracts";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { decideWorkspaceAction, getWorkspaceActions } from "./index.js";

oracleProperty({
  id: "workspace-access",
  owns: [
    "src/index.ts#decideWorkspaceAction",
    "src/index.ts#getWorkspaceActions",
  ],
  law: {
    statement:
      "Server decisions and advertised actions grant exactly the permissions of current membership, enabled capabilities and archive status.",
    authority: "Workspace roles and capability gating in policy.test.ts",
    limits: "Effective workspace roles after membership resolution.",
  },
  histories: {
    arbitrary: fc.record({
      roles: fc.option(fc.subarray(workspaceRoleSchema.options)),
      capabilities: fc.subarray(capabilitySchema.options),
      archived: fc.boolean(),
      organization: fc.constantFrom(
        null,
        "owner" as const,
        "admin" as const,
        "member" as const,
      ),
    }),
    runs: 500,
    fixedSeeds: [42],
  },
  driver({ roles, capabilities, archived, organization }, observe) {
    observe(
      "server",
      workspaceActionSchema.options
        .filter(
          (action) =>
            decideWorkspaceAction(
              roles,
              capabilities,
              action,
              archived,
              organization,
            ).outcome === "allow",
        )
        .sort(),
    );
    observe(
      "advertised",
      getWorkspaceActions(
        roles ?? [],
        capabilities,
        archived,
        organization,
      ).sort(),
    );
  },
  model({ roles, capabilities, archived, organization }) {
    const allowed: WorkspaceAction[] = [];
    if (!roles?.length) return allowed;
    const admin = roles.includes("admin");
    const manager =
      admin || organization === "owner" || organization === "admin";
    if (capabilities.includes("core")) {
      allowed.push("workspace.view");
      if (manager) allowed.push("workspace.setup");
      if (!archived) {
        if (manager) allowed.push("members.manage");
        if (admin) allowed.push("repositories.manage");
        if (admin || roles.includes("engineer"))
          allowed.push("engineering.use", "reviews.manage");
        if (roles.some((role) => role !== "viewer"))
          allowed.push("schedules.manage");
      }
    }
    if (!archived) {
      if (
        capabilities.includes("product") &&
        (admin || roles.includes("product_owner"))
      )
        allowed.push("product.use");
      if (
        capabilities.includes("design") &&
        (admin || roles.includes("designer"))
      )
        allowed.push("design.use");
      if (
        capabilities.includes("delivery") &&
        (admin || roles.includes("engineer"))
      )
        allowed.push("delivery.use");
    }
    return allowed.sort();
  },
  check(_, trace, expected) {
    return (
      differs("server", "authorized actions", trace[0]?.value, expected) ??
      differs("advertised", "visible actions", trace[1]?.value, expected) ??
      pass
    );
  },
});
