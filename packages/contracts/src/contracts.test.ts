import { describe, expect, it } from "vitest";
import { addWorkspaceMemberSchema, contextDraftPathSchema, contextDraftPublicationJobSchema, createWorkspaceSchema, repositoryConnectionSchema, repositorySynchronizationJobSchema, resolveContextDraftSchema, workspaceJobSchema, workspaceRoleSchema } from "./index.js";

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

  it("allows only canonical, traversal-safe draft paths and reference-only publication jobs", () => {
    expect(contextDraftPathSchema.parse("context/product/features/checkout.md")).toBe("context/product/features/checkout.md");
    expect(contextDraftPathSchema.safeParse("context/product/features/../../../outside.md").success).toBe(false);
    const job = { workspaceId: crypto.randomUUID(), draftId: crypto.randomUUID(), operationId: crypto.randomUUID(), requestedByUserId: crypto.randomUUID(), action: "product.use" };
    expect(contextDraftPublicationJobSchema.parse(job)).toEqual(job);
    expect(contextDraftPublicationJobSchema.safeParse({ ...job, content: "must remain in the draft record" }).success).toBe(false);
  });

  it("accepts only an explicit target revision and artifact for conflict resolution", () => {
    const artifact = { id: "feature-payments", type: "feature", title: "Payments", status: "active", owners: ["product@example.com"], capabilities: ["product"], relationships: [], markdown: "Resolved.\n" };
    const input = { targetRevision: "a".repeat(40), artifact };
    expect(resolveContextDraftSchema.parse(input)).toEqual(input);
    expect(resolveContextDraftSchema.safeParse({ ...input, conflicts: [], publicationOperationId: crypto.randomUUID() }).success).toBe(false);
  });
});
