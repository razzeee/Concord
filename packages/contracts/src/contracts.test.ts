import { describe, expect, expectTypeOf, it } from "vitest";
import { readSkillAdoptions } from "./repository-guidance.js";
import {
  addWorkspaceMemberSchema,
  sanitizeRunnerText,
  mcpInitializeResponseSchema,
  threadToolsSchema,
  adminUserSchema,
  applicationFileDetailSchema,
  applicationIndexCoverageSchema,
  applicationReindexJobSchema,
  applicationRepositorySnapshotFileSchema,
  applicationRepositorySnapshotRequestSchema,
  applicationRepositorySnapshotResponseSchema,
  codeSearchCollectionSchema,
  codeSearchFiltersSchema,
  contextDraftPathSchema,
  contextDraftPublicationJobSchema,
  contextBranchCheckJobSchema,
  retryDraftBranchCheckJobSchema,
  contextDraftSchema,
  contextPublicationModeSchema,
  patchWorkbenchThreadSchema,
  postWorkbenchMessageSchema,
  workbenchPermissionModeSchema,
  contextReindexJobSchema,
  contextReviewOpeningJobSchema,
  contextReviewSchema,
  contextReviewStateSchema,
  coverageExclusionReasonSchema,
  createAdminUserSchema,
  createWorkspaceSchema,
  fileSearchResultSchema,
  gitForgeConnectionSchema,
  gitForgeRepositorySelectionSchema,
  gitForgeRepositorySummarySchema,
  gitForgeWebhookDeliveryDedupeKey,
  gitForgeWebhookDeliveryKeySchema,
  gitForgeWebhookJobSchema,
  linkOidcIdentitySchema,
  omitUndefined,
  repositoryConnectionSchema,
  repositorySynchronizationJobSchema,
  resolveContextDraftSchema,
  saveAdminOidcProviderSchema,
  saveGitForgeConnectionSchema,
  sessionSchema,
  startImpersonationSchema,
  testGitForgeConnectionSchema,
  themePreferenceSchema,
  updateAdminUserSchema,
  updateThemePreferenceSchema,
  updateWorkspaceSchema,
  workspaceJobSchema,
  workspaceSchema,
} from "./index.js";

it("redacts both generations of workspace and MCP credentials", () => {
  expect(
    sanitizeRunnerText("concord_pat_a werkli_pat_b concord_mcp_c werkli_mcp_d"),
  ).toBe("[redacted] [redacted] [redacted] [redacted]");
});

it("identifies built-in MCP tools as Werkli", () => {
  const source = threadToolsSchema.shape.tools.element.shape.source;
  expect(source.parse("Werkli")).toBe("Werkli");
});

it("requires a successful MCP initialization with server metadata", () => {
  const result = {
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "werkli-mcp", version: "1" },
  };
  const response = { jsonrpc: "2.0", id: 1, result };
  expect(mcpInitializeResponseSchema.parse(response)).toEqual(response);
  for (const invalid of [
    { ...response, error: { code: -32600, message: "Invalid request" } },
    { ...response, result: undefined },
    { ...response, result: { ...result, serverInfo: {} } },
    {
      ...response,
      result: { ...result, serverInfo: { name: "server", version: " " } },
    },
  ]) {
    expect(mcpInitializeResponseSchema.safeParse(invalid).success).toBe(false);
  }
});

it("reads legacy skill adoptions until the Werkli file supersedes them", () => {
  const id = crypto.randomUUID();
  const adoptions = { [id]: ".agents/skills/ship/SKILL.md" };
  const legacy = {
    path: ".concord/skill-adoptions.json",
    content: JSON.stringify(adoptions),
  };
  expect(readSkillAdoptions([legacy])).toEqual(adoptions);
  expect(
    readSkillAdoptions([
      legacy,
      { path: ".werkli/skill-adoptions.json", content: "{}" },
    ]),
  ).toEqual({});
});

describe("workspace contract", () => {
  it("omits undefined request fields but keeps null and falsy values", () => {
    function request(offset: number | undefined) {
      return omitUndefined({
        limit: 0,
        enabled: false,
        note: "",
        target: null,
        offset,
      });
    }

    expectTypeOf(request).returns.toMatchTypeOf<{
      limit: number;
      offset?: number;
    }>();
    expect(request(undefined)).toStrictEqual({
      limit: 0,
      enabled: false,
      note: "",
      target: null,
    });
    expect(request(0)).toHaveProperty("offset", 0);
  });

  it("only exposes string-keyed fields in the request object", () => {
    const metadata = Symbol("metadata");
    const request = { limit: 0, internal: 1, [metadata]: "local" };
    Object.defineProperty(request, "internal", { enumerable: false });
    const fields = omitUndefined(request);
    expectTypeOf<keyof typeof fields>().toEqualTypeOf<"limit" | "internal">();
    expect(fields.internal).toBe(1);
    expect(Object.getOwnPropertySymbols(fields)).toEqual([]);
    expect(JSON.stringify(fields)).toBe('{"limit":0}');
  });

  it("uses the same Workbench message key for either UUID casing", () => {
    const requestId = "abcd1234-0000-4000-8000-0123456789ab";
    expect(
      postWorkbenchMessageSchema.parse({ requestId: requestId.toUpperCase() }),
    ).toEqual({
      requestId,
    });
  });

  it("defines strict account theme preferences", () => {
    expect(themePreferenceSchema.options).toEqual(["system", "light", "dark"]);
    expect(
      updateThemePreferenceSchema.parse({ themePreference: "dark" }),
    ).toEqual({ themePreference: "dark" });
    expect(
      updateThemePreferenceSchema.safeParse({
        themePreference: "light",
        userId: crypto.randomUUID(),
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.parse({
        user: {
          id: crypto.randomUUID(),
          email: "user@example.com",
          name: "User",
          isAdministrator: false,
          themePreference: "system",
        },
        impersonation: {
          impersonator: {
            id: crypto.randomUUID(),
            email: "admin@example.com",
            name: "Admin",
          },
          expiresAt: new Date().toISOString(),
        },
      }).impersonation?.impersonator.email,
    ).toBe("admin@example.com");
    expect(
      startImpersonationSchema.parse({ reason: "  Debugging permissions  " }),
    ).toEqual({ reason: "Debugging permissions" });
  });

  it("reports both missing core and repeated capabilities", () => {
    const result = createWorkspaceSchema.safeParse({
      name: "Werkli",
      slug: "concord",
      capabilities: ["product", "product"],
    });
    expect(result.error?.issues.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        "Core capability is required",
        "Capabilities must be unique",
      ]),
    );
  });

  it("rejects reserved workspace slugs", () => {
    for (const slug of [
      "login",
      "admin",
      "workspaces",
      "api",
      "health",
      "assets",
    ]) {
      expect(
        createWorkspaceSchema.safeParse({
          name: "Reserved",
          slug,
          capabilities: ["core"],
        }).success,
      ).toBe(false);
    }
    expect(
      createWorkspaceSchema.safeParse({
        name: "Acme",
        slug: "acme",
        capabilities: ["core"],
      }).success,
    ).toBe(true);
  });

  it.each([
    { roles: [] },
    { roles: ["viewer", "viewer"] },
    { roles: ["unknown"] },
  ])("rejects invalid workspace role assignments: $roles", ({ roles }) => {
    expect(
      addWorkspaceMemberSchema.safeParse({ email: "member@example.com", roles })
        .success,
    ).toBe(false);
  });

  it("requires the requesting user in workspace jobs", () => {
    expect(
      workspaceJobSchema.safeParse({
        workspaceId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        action: "workspace.setup",
      }).success,
    ).toBe(false);
    expect(
      workspaceJobSchema.safeParse({
        workspaceId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        requestedByUserId: crypto.randomUUID(),
        action: "product.use",
      }).success,
    ).toBe(false);
    expect(
      workspaceJobSchema.parse({
        workspaceId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        requestedByUserId: crypto.randomUUID(),
        action: "workspace.setup",
        systemOperation: true,
      }),
    ).toMatchObject({ systemOperation: true });
  });

  it("publishes workspace context directly unless review mode is explicitly selected", () => {
    expect(contextPublicationModeSchema.options).toEqual([
      "direct",
      "forge_review",
    ]);
    expect(
      updateWorkspaceSchema.parse({ contextPublicationMode: "forge_review" }),
    ).toEqual({ contextPublicationMode: "forge_review" });
    expect(
      updateWorkspaceSchema.parse({
        name: "Renamed",
        capabilities: ["core", "product"],
        archived: false,
      }),
    ).toEqual({
      name: "Renamed",
      capabilities: ["core", "product"],
      archived: false,
    });
    expect(updateWorkspaceSchema.safeParse({}).success).toBe(false);
    expect(
      updateWorkspaceSchema.safeParse({ capabilities: ["product"] }).success,
    ).toBe(false);
    expect(
      updateWorkspaceSchema.safeParse({
        contextPublicationMode: "forge_review",
        slug: "cannot-change-slug",
      }).success,
    ).toBe(false);

    const workspace = {
      id: crypto.randomUUID(),
      name: "Werkli",
      slug: "concord",
      capabilities: ["core"],
      roles: ["admin"],
      actions: ["workspace.view"],
      contextPublicationMode: "direct",
      workbenchPermissionMode: "supervised",
      archivedAt: null,
      createdAt: "2026-09-03T12:00:00.000Z",
    };
    expect(workspaceSchema.parse(workspace)).toEqual(workspace);
    for (const field of [
      "contextPublicationMode",
      "workbenchPermissionMode",
      "archivedAt",
    ] as const) {
      expect(
        workspaceSchema.safeParse({ ...workspace, [field]: undefined }).success,
      ).toBe(false);
    }
  });

  it("validates workbench permission modes on workspace and thread updates", () => {
    expect(workbenchPermissionModeSchema.options).toEqual([
      "supervised",
      "full_access",
    ]);
    expect(
      updateWorkspaceSchema.parse({ workbenchPermissionMode: "full_access" }),
    ).toEqual({ workbenchPermissionMode: "full_access" });
    expect(
      patchWorkbenchThreadSchema.parse({ permissionMode: "full_access" }),
    ).toEqual({ permissionMode: "full_access" });
    expect(patchWorkbenchThreadSchema.safeParse({}).success).toBe(false);
    expect(
      patchWorkbenchThreadSchema.safeParse({ permissionMode: "yolo" }).success,
    ).toBe(false);
  });

  it("keeps repository credentials out of public connections and queued jobs", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      kind: "context",
      url: "https://git.example/context.git",
      generation: 1,
      ref: "main",
      status: "never_synchronized",
      revision: null,
      sourceTimestamp: null,
      synchronizedAt: null,
      errorCode: null,
      provider: null,
    };
    expect(repositoryConnectionSchema.parse(connection)).toEqual(connection);
    expect(
      repositoryConnectionSchema.safeParse({
        ...connection,
        credential: { token: "secret" },
      }).success,
    ).toBe(false);

    const job = {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      generation: 1,
      operationId: crypto.randomUUID(),
      requestedByUserId: crypto.randomUUID(),
      action: "repositories.manage",
    };
    expect(repositorySynchronizationJobSchema.parse(job)).toEqual(job);
    expect(
      repositorySynchronizationJobSchema.safeParse({
        ...job,
        credential: { token: "secret" },
      }).success,
    ).toBe(false);
  });

  it("requires nullable provider metadata on repository connections", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      kind: "context",
      url: "https://forge.example.test/team/context.git",
      generation: 1,
      ref: "main",
      status: "current",
      revision: "a".repeat(40),
      sourceTimestamp: "2026-09-03T12:00:00.000Z",
      synchronizedAt: "2026-09-03T12:01:00.000Z",
      errorCode: null,
      provider: {
        type: "forgejo",
        connectionId: crypto.randomUUID(),
        externalRepositoryId: 84,
        fullName: "team/context",
        defaultBranch: "main",
      },
    };

    expect(repositoryConnectionSchema.parse(connection)).toEqual(connection);
    const { provider: _, ...withoutProvider } = connection;
    expect(repositoryConnectionSchema.safeParse(withoutProvider).success).toBe(
      false,
    );
  });

  it("defines strict accessible repository summaries and context/application selections", () => {
    const repository = {
      externalRepositoryId: 84,
      fullName: "team/subgroup/context",
      defaultBranch: "main",
    };
    expect(gitForgeRepositorySummarySchema.parse(repository)).toEqual(
      repository,
    );
    expect(
      gitForgeRepositorySummarySchema.safeParse({
        ...repository,
        token: "secret-token",
      }).success,
    ).toBe(false);
    expect(
      gitForgeRepositorySelectionSchema.parse({
        kind: "context",
        externalRepositoryId: 84,
      }),
    ).toEqual({ kind: "context", externalRepositoryId: 84 });
    expect(
      gitForgeRepositorySelectionSchema.parse({
        kind: "primary_application",
        externalRepositoryId: 85,
      }),
    ).toEqual({ kind: "primary_application", externalRepositoryId: 85 });
    expect(
      gitForgeRepositorySelectionSchema.safeParse({
        kind: "other",
        externalRepositoryId: 84,
      }).success,
    ).toBe(false);
  });

  it("allows only canonical, traversal-safe draft paths and reference-only publication jobs", () => {
    expect(
      contextDraftPathSchema.parse("context/product/features/checkout.md"),
    ).toBe("context/product/features/checkout.md");
    expect(
      contextDraftPathSchema.safeParse("context/product/personas/shopper.md")
        .success,
    ).toBe(true);
    expect(
      contextDraftPathSchema.safeParse(
        "context/product/journeys/return-purchase.md",
      ).success,
    ).toBe(true);
    expect(
      contextDraftPathSchema.safeParse(
        "context/product/features/../../../outside.md",
      ).success,
    ).toBe(false);
    const job = {
      workspaceId: crypto.randomUUID(),
      draftId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      requestedByUserId: crypto.randomUUID(),
      action: "product.use",
    };
    expect(contextDraftPublicationJobSchema.parse(job)).toEqual(job);
    expect(
      contextDraftPublicationJobSchema.safeParse({
        ...job,
        content: "must remain in the draft record",
      }).success,
    ).toBe(false);
  });

  it("distinguishes scheduled branch checks from fenced draft retries", () => {
    const retry = {
      draftId: crypto.randomUUID(),
      publicationOperationId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    };
    expect(contextBranchCheckJobSchema.parse({})).toEqual({});
    expect(contextBranchCheckJobSchema.safeParse(retry).success).toBe(false);
    expect(retryDraftBranchCheckJobSchema.parse(retry)).toEqual(retry);
    expect(retryDraftBranchCheckJobSchema.safeParse({}).success).toBe(false);
    for (const invalid of [
      null,
      { draftId: retry.draftId },
      { ...retry, requestId: "invalid" },
      { queue: "unknown" },
    ]) {
      expect(contextBranchCheckJobSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(retryDraftBranchCheckJobSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("accepts only an explicit target revision and artifact for conflict resolution", () => {
    const artifact = {
      id: "feature-payments",
      type: "feature",
      title: "Payments",
      status: "active",
      owners: ["product@example.com"],
      capabilities: ["product"],
      relationships: [],
      markdown: "Resolved.\n",
    };
    const input = { targetRevision: "a".repeat(40), artifact };
    expect(resolveContextDraftSchema.parse(input)).toEqual(input);
    expect(
      resolveContextDraftSchema.safeParse({
        ...input,
        conflicts: [],
        publicationOperationId: crypto.randomUUID(),
      }).success,
    ).toBe(false);
  });

  it("exposes nested review state and keeps review jobs reference-only", () => {
    const workspaceId = crypto.randomUUID();
    const draftId = crypto.randomUUID();
    const reviewId = crypto.randomUUID();
    const operationId = crypto.randomUUID();
    const connectionId = crypto.randomUUID();
    const revision = "a".repeat(40);
    const review = {
      id: reviewId,
      state: "open",
      generation: 1,
      target: { branch: "main", revision },
      head: { branch: `concord/context/${draftId}`, revision: "b".repeat(40) },
      pullRequest: {
        id: 71,
        number: 12,
        url: "https://forge.example.test/team/context/pulls/12",
      },
      approval: null,
      merge: null,
      closedAt: null,
      error: null,
      createdAt: "2026-09-03T12:00:00.000Z",
      updatedAt: "2026-09-03T12:01:00.000Z",
    };
    expect(contextReviewStateSchema.options).toEqual([
      "open",
      "approved",
      "merged",
      "closed",
      "stale",
      "unavailable",
    ]);
    expect(contextReviewSchema.parse(review)).toEqual(review);

    const draft = {
      id: draftId,
      number: 1,
      workspaceId,
      path: "context/product/features/checkout.md",
      baseRevision: revision,
      status: "reviewing",
      artifact: {
        id: "checkout",
        type: "feature",
        title: "Checkout",
        status: "active",
        owners: [],
        capabilities: ["product"],
        relationships: [],
        markdown: "Review me.\n",
      },
      markdown: "Review me.\n",
      conflictRevision: null,
      conflicts: [],
      publicationOperationId: operationId,
      branch: review.head.branch,
      publishedRevision: null,
      publishedMarkdown: null,
      review,
      createdAt: "2026-09-03T12:00:00.000Z",
      updatedAt: "2026-09-03T12:01:00.000Z",
    };
    expect(contextDraftSchema.parse(draft)).toEqual(draft);

    const openingJob = {
      workspaceId,
      draftId,
      reviewId,
      generation: 1,
      operationId,
      requestedByUserId: crypto.randomUUID(),
      action: "product.use",
    };
    expect(contextReviewOpeningJobSchema.parse(openingJob)).toEqual(openingJob);
    expect(
      contextReviewOpeningJobSchema.safeParse({
        ...openingJob,
        content: "not stable outbox data",
      }).success,
    ).toBe(false);

    const reindexJob = {
      workspaceId,
      connectionId,
      generation: 2,
      revision,
      operationId: crypto.randomUUID(),
    };
    expect(contextReindexJobSchema.parse(reindexJob)).toEqual(reindexJob);
    expect(
      contextReindexJobSchema.safeParse({ ...reindexJob, files: [] }).success,
    ).toBe(false);
  });
});

describe("application code index contracts", () => {
  const revision = "a".repeat(40);
  const connectionId = "11111111-1111-4111-8111-111111111111";

  it("defines strict isolated snapshot input and bounded files", () => {
    const request = {
      url: "https://git.example.test/team/application.git",
      revision,
      isolationKey: "22222222-2222-4222-8222-222222222222",
      credential: { token: "secret" },
    };
    expect(applicationRepositorySnapshotRequestSchema.parse(request)).toEqual(
      request,
    );
    expect(
      applicationRepositorySnapshotRequestSchema.safeParse({
        ...request,
        ref: "main",
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotRequestSchema.safeParse({
        ...request,
        isolationKey: "shared",
      }).success,
    ).toBe(false);

    const file = {
      path: "src/main.ts",
      content: "x".repeat(1024 * 1024),
      byteCount: 1024 * 1024,
      language: null,
    };
    expect(applicationRepositorySnapshotFileSchema.parse(file)).toEqual(file);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        content: `${file.content}x`,
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        byteCount: file.byteCount + 1,
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        content: "é".repeat(600_000),
        byteCount: 1_200_000,
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        executable: true,
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        path: "src/../secret.ts",
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotFileSchema.safeParse({
        ...file,
        path: "src//main.ts",
      }).success,
    ).toBe(false);

    const coverage = {
      totalFileCount: 10_001,
      indexedFileCount: 10_001,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    expect(
      applicationRepositorySnapshotResponseSchema.safeParse({
        revision,
        files: Array(10_001).fill({
          path: "src/main.ts",
          content: "",
          byteCount: 0,
          language: null,
        }),
        coverage,
      }).success,
    ).toBe(false);
    expect(
      applicationRepositorySnapshotResponseSchema.safeParse({
        revision,
        files: [],
        exclusions: [],
        coverage: { ...coverage, totalFileCount: 0, indexedFileCount: 0 },
      }).success,
    ).toBe(false);
  });

  it("enumerates exclusions and rejects negative coverage counts", () => {
    expect(coverageExclusionReasonSchema.options).toEqual([
      "binary",
      "oversized",
      "generated",
      "ignored",
      "policyDenied",
      "symlink",
    ]);
    const coverage = {
      totalFileCount: 8,
      indexedFileCount: 2,
      excludedFileCount: 6,
      exclusionCounts: {
        binary: 1,
        oversized: 1,
        generated: 1,
        ignored: 1,
        policyDenied: 1,
        symlink: 1,
      },
    };
    expect(applicationIndexCoverageSchema.parse(coverage)).toEqual(coverage);
    expect(
      applicationIndexCoverageSchema.safeParse({
        ...coverage,
        indexedFileCount: -1,
      }).success,
    ).toBe(false);
    expect(
      applicationIndexCoverageSchema.safeParse({
        ...coverage,
        exclusionCounts: { ...coverage.exclusionCounts, binary: -1 },
      }).success,
    ).toBe(false);
  });

  it("bounds code search and keeps the application job reference-only", () => {
    expect(codeSearchFiltersSchema.parse({ q: "account" })).toEqual({
      q: "account",
    });
    expect(
      codeSearchFiltersSchema.safeParse({
        q: "x".repeat(201),
      }).success,
    ).toBe(false);

    const job = {
      workspaceId: crypto.randomUUID(),
      connectionId,
      generation: 1,
      revision,
      operationId: crypto.randomUUID(),
    };
    expect(applicationReindexJobSchema.parse(job)).toEqual(job);
    expect(
      applicationReindexJobSchema.safeParse({ ...job, files: [] }).success,
    ).toBe(false);
  });

  it("requires revision provenance on file results, collections, and file detail", () => {
    const base = {
      connectionId,
      sourceGeneration: 1,
      revision,
      path: "src/main.ts",
    };
    const file = {
      ...base,
      checksum: "b".repeat(64),
      byteCount: 12,
      language: "typescript",
    };
    expect(fileSearchResultSchema.parse(file)).toEqual(file);
    expect(
      fileSearchResultSchema.safeParse({ ...file, connectionId: undefined })
        .success,
    ).toBe(false);
    expect(
      fileSearchResultSchema.safeParse({ ...file, sourceGeneration: undefined })
        .success,
    ).toBe(false);

    const filters = { q: "main" };
    const repository = {
      connectionId,
      kind: "primary_application",
      url: "https://git.example.test/team/application.git",
      ref: "main",
      fullName: "team/application",
    };
    const coverage = {
      totalFileCount: 1,
      indexedFileCount: 1,
      excludedFileCount: 0,
      exclusionCounts: {
        binary: 0,
        oversized: 0,
        generated: 0,
        ignored: 0,
        policyDenied: 0,
        symlink: 0,
      },
    };
    const metadata = {
      repository,
      indexedRevision: revision,
      sourceRevision: revision,
      sourceStatus: "current",
      sourceErrorCode: null,
      indexStatus: "current",
      coverage,
    };
    expect(
      codeSearchCollectionSchema.parse({
        ...metadata,
        filters,
        folders: [],
        sourceGeneration: 1,
        fileMatchCount: 1,
        files: [file],
      }),
    ).toBeDefined();
    expect(
      codeSearchCollectionSchema.safeParse({
        ...metadata,
        filters,
        folders: [],
        sourceGeneration: 1,
        fileMatchCount: 0,
        files: [file],
      }).success,
    ).toBe(false);
    expect(
      applicationFileDetailSchema.parse({
        ...metadata,
        ...file,
        content: "function main() {}",
      }),
    ).toMatchObject(base);
    expect(
      applicationFileDetailSchema.safeParse({
        ...metadata,
        ...file,
        content: "function main() {}",
        ref: "latest",
      }).success,
    ).toBe(false);
    expect(
      codeSearchCollectionSchema.safeParse({
        ...metadata,
        repository: { ...repository, kind: "context" },
        filters,
        folders: [],
        sourceGeneration: 1,
        fileMatchCount: 1,
        files: [file],
      }).success,
    ).toBe(false);
  });
});

describe("Git forge connection contract", () => {
  it("normalizes strict save and test input", () => {
    const input = {
      provider: "gitlab" as const,
      baseUrl: " https://git.example.test/gitlab/// ",
      token: "secret-token",
    };

    expect(saveGitForgeConnectionSchema.parse(input)).toEqual({
      provider: "gitlab",
      baseUrl: "https://git.example.test/gitlab",
      token: "secret-token",
    });
    expect(testGitForgeConnectionSchema.parse(input)).toEqual({
      provider: "gitlab",
      baseUrl: "https://git.example.test/gitlab",
      token: "secret-token",
    });
    expect(
      saveGitForgeConnectionSchema.parse({
        baseUrl: "https://forge.example.test/",
        token: "secret-token",
      }),
    ).toEqual({
      provider: "forgejo",
      baseUrl: "https://forge.example.test",
      token: "secret-token",
    });
    expect(
      saveGitForgeConnectionSchema.safeParse({
        ...input,
        webhookSecret: "must-be-generated-server-side",
      }).success,
    ).toBe(false);
    expect(
      saveGitForgeConnectionSchema.safeParse({
        baseUrl: "https://user:password@forge.example.test",
        token: "secret-token",
      }).success,
    ).toBe(false);
    expect(
      saveGitForgeConnectionSchema.safeParse({
        baseUrl: "https://forge.example.test?token=secret",
        token: "secret-token",
      }).success,
    ).toBe(false);
  });

  it("exposes credential state without exposing either secret", () => {
    const connection = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      provider: "gitlab" as const,
      baseUrl: "https://git.example.test/gitlab",
      account: { id: 42, username: "octo" },
      status: "current",
      errorCode: null,
      credentialConfigured: true,
      generation: 1,
      createdAt: "2026-09-03T12:00:00.000Z",
      updatedAt: "2026-09-03T12:00:00.000Z",
    };

    expect(gitForgeConnectionSchema.parse(connection)).toEqual(connection);
    expect(
      gitForgeConnectionSchema.safeParse({
        ...connection,
        token: "secret-token",
      }).success,
    ).toBe(false);
    expect(
      gitForgeConnectionSchema.safeParse({
        ...connection,
        webhookSecret: "webhook-secret",
      }).success,
    ).toBe(false);
    expect(
      gitForgeConnectionSchema.safeParse({
        ...connection,
        apiTokenEncrypted: "ciphertext",
      }).success,
    ).toBe(false);
    expect(
      gitForgeConnectionSchema.safeParse({
        ...connection,
        webhookSecretEncrypted: "ciphertext",
      }).success,
    ).toBe(false);
  });

  it("scopes delivery deduplication to a connection and queues references only", () => {
    const connectionId = crypto.randomUUID();
    const delivery = { connectionId, deliveryId: "delivery-123" };

    expect(gitForgeWebhookDeliveryKeySchema.parse(delivery)).toEqual(delivery);
    expect(gitForgeWebhookDeliveryDedupeKey(delivery)).toBe(
      `${connectionId}:delivery-123`,
    );
    expect(
      gitForgeWebhookDeliveryDedupeKey({
        ...delivery,
        connectionId: crypto.randomUUID(),
      }),
    ).not.toBe(gitForgeWebhookDeliveryDedupeKey(delivery));
    expect(
      gitForgeWebhookDeliveryDedupeKey({
        ...delivery,
        deliveryId: "delivery-124",
      }),
    ).not.toBe(gitForgeWebhookDeliveryDedupeKey(delivery));
    expect(gitForgeWebhookJobSchema.parse(delivery)).toEqual(delivery);
    expect(
      gitForgeWebhookJobSchema.safeParse({
        ...delivery,
        rawBody: '{"token":"secret"}',
      }).success,
    ).toBe(false);
    expect(
      gitForgeWebhookJobSchema.safeParse({
        ...delivery,
        checksum: "a".repeat(64),
      }).success,
    ).toBe(false);
    expect(
      gitForgeWebhookJobSchema.safeParse({ deliveryId: delivery.deliveryId })
        .success,
    ).toBe(false);
  });
});

describe("admin user management contracts", () => {
  it("normalizes user creation input and rejects weak passwords or password hashes in responses", () => {
    const parsed = createAdminUserSchema.parse({
      handle: "ada",
      name: "  Ada Lovelace  ",
      email: "  Ada@Example.com ",
      password: "a-very-long-password",
    });
    expect(parsed).toEqual({
      name: "Ada Lovelace",
      handle: "ada",
      email: "ada@example.com",
      password: "a-very-long-password",
      isAdministrator: false,
    });
    expect(
      createAdminUserSchema.safeParse({ ...parsed, password: "short" }).success,
    ).toBe(false);
    expect(updateAdminUserSchema.safeParse({}).success).toBe(false);
    expect(
      updateAdminUserSchema.safeParse({ isAdministrator: true }).success,
    ).toBe(true);
    expect(
      updateAdminUserSchema.safeParse({ password: "new-long-password" })
        .success,
    ).toBe(true);
    expect(
      adminUserSchema.safeParse({
        id: crypto.randomUUID(),
        email: "ada@example.com",
        name: "Ada Lovelace",
        isAdministrator: false,
        createdAt: "2026-09-03T12:00:00.000Z",
        oidcIdentities: [],
        passwordHash: "must-never-appear",
      }).success,
    ).toBe(false);
  });

  it("validates exact HTTPS OIDC issuer URLs without credentials, query, fragment, or discovery suffix", () => {
    expect(
      linkOidcIdentitySchema.parse({
        issuer: " https://identity.example.org/tenant/ ",
        subject: " provider-subject ",
      }),
    ).toEqual({
      issuer: "https://identity.example.org/tenant/",
      subject: "provider-subject",
    });
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "http://identity.example.org",
        subject: "sub",
      }).success,
    ).toBe(false);
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "https://user:pass@identity.example.org",
        subject: "sub",
      }).success,
    ).toBe(false);
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "https://identity.example.org?x=1",
        subject: "sub",
      }).success,
    ).toBe(false);
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "https://identity.example.org#frag",
        subject: "sub",
      }).success,
    ).toBe(false);
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "https://identity.example.org/.well-known/openid-configuration",
        subject: "sub",
      }).success,
    ).toBe(false);
    expect(
      linkOidcIdentitySchema.safeParse({
        issuer: "https://identity.example.org",
        subject: "   ",
      }).success,
    ).toBe(false);
  });

  it("validates admin OIDC provider configuration and allowed email domains", () => {
    expect(
      saveAdminOidcProviderSchema.parse({
        issuer: " https://identity.example.org ",
        clientId: " concord ",
        clientSecret: " secret-value ",
        allowedEmailDomains: [
          " Company.COM ",
          "company.com",
          "sub.example.org",
        ],
      }),
    ).toEqual({
      enabled: true,
      issuer: "https://identity.example.org",
      clientId: "concord",
      clientSecret: "secret-value",
      autoProvisionUsers: true,
      allowedEmailDomains: ["company.com", "sub.example.org"],
    });
    expect(
      saveAdminOidcProviderSchema.safeParse({
        issuer: "https://identity.example.org",
        clientId: "concord",
        allowedEmailDomains: ["@company.com"],
      }).success,
    ).toBe(false);
  });
});
