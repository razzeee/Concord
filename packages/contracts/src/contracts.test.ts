import { describe, expect, it } from "vitest";
import { addWorkspaceMemberSchema, createWorkspaceSchema, repositoryConnectionSchema, repositorySynchronizationJobSchema, workspaceJobSchema, workspaceRoleSchema } from "./index.js";

describe("workspace contract", () => {
  it("requires the core capability", () => {
    const result = createWorkspaceSchema.safeParse({
      name: "Concord",
      slug: "concord",
      capabilities: ["product"],
    });
    expect(result.success).toBe(false);
  });

  it("rejects duplicate capabilities", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Concord", slug: "concord", capabilities: ["core", "core"] }).success).toBe(false);
  });

  it("defines every workspace role", () => {
    expect(workspaceRoleSchema.options).toEqual(["owner", "product_contributor", "designer", "engineer", "reviewer", "viewer"]);
  });

  it("normalizes member email addresses", () => {
    expect(addWorkspaceMemberSchema.parse({ email: " Member@Example.com ", role: "viewer" }).email).toBe("member@example.com");
  });

  it("requires the requesting user in workspace jobs", () => {
    expect(workspaceJobSchema.safeParse({ workspaceId: crypto.randomUUID(), operationId: crypto.randomUUID(), action: "workspace.setup" }).success).toBe(false);
    expect(workspaceJobSchema.safeParse({ workspaceId: crypto.randomUUID(), operationId: crypto.randomUUID(), requestedByUserId: crypto.randomUUID(), action: "product.use" }).success).toBe(false);
  });

  it("keeps repository credentials out of public connections and queued jobs", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      kind: "context",
      url: "https://git.example/context.git",
      ref: "main",
      status: "never_synchronized",
      revision: null,
      sourceTimestamp: null,
      synchronizedAt: null,
      errorCode: null,
    };
    expect(repositoryConnectionSchema.parse(connection)).toEqual(connection);
    expect(repositoryConnectionSchema.safeParse({ ...connection, credential: { token: "secret" } }).success).toBe(false);

    const job = {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      generation: 1,
      operationId: crypto.randomUUID(),
      requestedByUserId: crypto.randomUUID(),
      action: "repositories.manage",
    };
    expect(repositorySynchronizationJobSchema.parse(job)).toEqual(job);
    expect(repositorySynchronizationJobSchema.safeParse({ ...job, credential: { token: "secret" } }).success).toBe(false);
  });
});
