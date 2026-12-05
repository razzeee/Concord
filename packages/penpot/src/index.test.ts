import { describe, expect, it, vi } from "vitest";
import {
  createPenpotProvider,
  extractPenpotDesignBrief,
  formatDesignBriefsForPrompt,
  PenpotError,
} from "./index.js";
import { fileFixture, historyFixture, ids } from "./fixtures.js";

describe("Penpot provider", () => {
  it("preserves arbitrary design properties without coercing shape objects while sorting", async () => {
    const file = fileFixture();
    Object.assign(file.data.pagesIndex[ids.page]!.objects[ids.board]!, {
      toString: "plugin-owned property",
    });
    const snapshot = await createPenpotProvider(
      "https://design.example",
      "secret",
      async () => Response.json(file),
    ).readFile(ids.file);
    expect(snapshot.document).toEqual(file);
    expect(snapshot.objects.some((object) => object.id === ids.board)).toBe(
      true,
    );
  });

  it("decodes UTF-8 split across network chunks", async () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ id: ids.file, fullname: "\u00c9lodie" }),
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => new Response(body),
      ).testConnection(),
    ).resolves.toEqual({ id: ids.file, name: "\u00c9lodie" });
  });

  it("sanitizes body stream failures and rejects invalid UTF-8", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("secret https://private.example"));
      },
    });
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => new Response(body),
      ).testConnection(),
    ).rejects.toMatchObject({
      code: "penpot_unavailable",
      message: expect.not.stringMatching(/secret|https:/),
    });
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => new Response(Uint8Array.of(255)),
      ).testConnection(),
    ).rejects.toMatchObject({ code: "penpot_invalid_response" });
  });
  it.each(["headers", "stream"])(
    "rejects bodies larger than 32 MiB using %s and cancels the stream",
    async (mode) => {
      const cancel = vi.fn();
      let chunks = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunks++ < 40)
            controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
          else controller.close();
        },
        cancel,
      });
      const response = new Response(body, {
        headers:
          mode === "headers"
            ? { "content-length": String(33 * 1024 * 1024) }
            : {},
      });
      await expect(
        createPenpotProvider(
          "https://design.example",
          "secret",
          async () => response,
        ).testConnection(),
      ).rejects.toMatchObject({ code: "penpot_invalid_response" });
      expect(cancel).toHaveBeenCalled();
      if (mode === "headers") expect(chunks).toBeLessThan(3);
    },
  );

  it.each(["fetch", "body"])(
    "times out a stalled %s with a sanitized error and aborts transport",
    async (mode) => {
      vi.useFakeTimers();
      try {
        let signal: AbortSignal | null | undefined;
        const cancel = vi.fn();
        const provider = createPenpotProvider(
          "https://design.example",
          "secret",
          async (_input, init) => {
            signal = init?.signal;
            if (mode === "fetch") return new Promise<Response>(() => {});
            return new Response(new ReadableStream({ cancel }));
          },
        );
        const assertion = expect(
          provider.testConnection(),
        ).rejects.toMatchObject({
          code: "penpot_unavailable",
          message: expect.not.stringMatching(/secret|https:/),
        });
        await vi.advanceTimersByTimeAsync(15_001);
        await assertion;
        expect(signal?.aborted).toBe(true);
        if (mode === "body") expect(cancel).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("rejects an already-followed redirect even when injected fetch returns HTTP 200", async () => {
    const response = Response.json({ id: ids.file, fullname: "Owner" });
    Object.defineProperty(response, "redirected", { value: true });
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => response,
      ).testConnection(),
    ).rejects.toMatchObject({ code: "penpot_unavailable" });
  });
  it("lists the native bare snapshot array and reads history by snapshot UUID with source revision", async () => {
    const historical = { ...fileFixture(), revn: 12, vern: 12345 };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(historyFixture))
      .mockResolvedValueOnce(Response.json(historical));
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    await expect(provider.listSnapshots(ids.file)).resolves.toEqual([
      { id: ids.snapshot, label: "Before checkout redesign", revision: 12 },
    ]);
    const snapshot = await provider.readSnapshot(ids.file, ids.snapshot);
    expect(snapshot).toMatchObject({
      revision: 12,
      version: 0,
      document: historical,
    });
    expect(transport).toHaveBeenNthCalledWith(
      1,
      "https://design.example/api/main/methods/get-file-snapshots",
      expect.objectContaining({ body: JSON.stringify({ fileId: ids.file }) }),
    );
    expect(transport).toHaveBeenNthCalledWith(
      2,
      "https://design.example/api/main/methods/get-file-snapshot",
      expect.objectContaining({
        body: JSON.stringify({ fileId: ids.file, id: ids.snapshot }),
      }),
    );
  });

  it.each(
    [
      {},
      { snapshots: historyFixture },
      [null],
      [{ ...historyFixture[0], revn: "12" }],
      [{ ...historyFixture[0], label: null }],
    ].map((response) => ({ response })),
  )("rejects malformed snapshot lists: $response", async ({ response }) => {
    await expect(
      createPenpotProvider("https://design.example", "secret", async () =>
        Response.json(response),
      ).listSnapshots(ids.file),
    ).rejects.toMatchObject({ code: "penpot_invalid_response" });
  });

  it("keeps historical checksums stable after a current-file rename and project move", async () => {
    const first = { ...fileFixture(), revn: 12 };
    const second = {
      ...first,
      name: "Renamed checkout",
      projectId: ids.library,
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    const a = await provider.readSnapshot(ids.file, ids.snapshot);
    const b = await provider.readSnapshot(ids.file, ids.snapshot);
    expect(b.checksum).toBe(a.checksum);
    expect(b).toMatchObject({
      name: second.name,
      revision: 12,
      version: 0,
      document: second,
    });
    expect(b.objects[0]?.name).toBe(second.name);
    expect(b.sourceUrl).toContain(`project-id=${second.projectId}`);
    expect(a.document).toEqual(first);
  });

  it("counts a current-file rename as a checksum change", async () => {
    const first = fileFixture();
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(
        Response.json({ ...first, name: "Renamed checkout" }),
      );
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    const a = await provider.readFile(ids.file);
    const b = await provider.readFile(ids.file);
    expect(b.checksum).not.toBe(a.checksum);
  });

  it("includes the snapshot's stored file-format version in its historical checksum", async () => {
    const first = { ...fileFixture(), revn: 12 };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(
        Response.json({ ...first, version: first.version + 1 }),
      );
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    const a = await provider.readSnapshot(ids.file, ids.snapshot);
    const b = await provider.readSnapshot(ids.file, ids.snapshot);
    expect(b.checksum).not.toBe(a.checksum);
    expect(b.version).toBe(0);
    expect(b.document.version).toBe(first.version + 1);
  });

  it("keeps historical checksums stable despite generated vern, permission changes and object key order", async () => {
    const first = { ...fileFixture(), revn: 12, vern: 124 };
    const second = {
      ...first,
      vern: 7654,
      modifiedAt: "2026-09-06T12:00:00Z",
      permissions: { canRead: true },
      data: Object.fromEntries(Object.entries(first.data).reverse()),
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    const a = await provider.readSnapshot(ids.file, ids.snapshot);
    const b = await provider.readSnapshot(ids.file, ids.snapshot);
    expect(b.checksum).toBe(a.checksum);
    expect(b.version).toBe(0);
    expect(b.document.vern).toBe(7654);
    expect(a.document.vern).toBe(124);
  });

  it("hashes nested design metadata and array order, while tracking revn and current vern separately", async () => {
    const first = fileFixture();
    const metadata = {
      ...first,
      revn: 43,
      vern: 9,
      permissions: {},
      modifiedAt: "2026-09-06T12:00:00Z",
    };
    const changed = fileFixture();
    changed.data.pluginData["concord/test"].permissions = "a design edit";
    const arrayChanged = fileFixture();
    arrayChanged.data.pagesIndex[ids.page]!.objects[ids.board]!.shapes = [
      ids.shape,
      ids.zero,
    ];
    const transport = vi.fn<typeof fetch>();
    for (const file of [first, metadata, changed, arrayChanged])
      transport.mockResolvedValueOnce(Response.json(file));
    const provider = createPenpotProvider(
      "https://design.example",
      "secret",
      transport,
    );
    const a = await provider.readFile(ids.file);
    const b = await provider.readFile(ids.file);
    expect(b).toMatchObject({ checksum: a.checksum, revision: 43, version: 9 });
    expect((await provider.readFile(ids.file)).checksum).not.toBe(a.checksum);
    expect((await provider.readFile(ids.file)).checksum).not.toBe(a.checksum);
  });
  it("normalizes file, non-root boards, page flows and main-instance components without losing design data", async () => {
    const file = fileFixture();
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(file));
    const snapshot = await createPenpotProvider(
      "https://design.example/penpot/",
      "secret",
      transport,
    ).readFile(ids.file);
    expect(snapshot).toMatchObject({
      fileId: ids.file,
      name: "Checkout",
      revision: 42,
      version: 8,
      sourceModifiedAt: file.modifiedAt,
      document: file,
    });
    expect(snapshot.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(
      snapshot.objects.map(({ id, kind, name, pageId }) => ({
        id,
        kind,
        name,
        pageId,
      })),
    ).toEqual([
      { id: ids.file, kind: "file", name: "Checkout", pageId: null },
      { id: ids.board, kind: "board", name: "", pageId: ids.page },
      { id: ids.flow, kind: "flow", name: "Purchase", pageId: ids.page },
      {
        id: ids.component,
        kind: "component",
        name: "Button",
        pageId: ids.page,
      },
    ]);
    expect(snapshot.sourceUrl).toContain(
      "https://design.example/penpot/#/workspace?",
    );
    expect(snapshot.sourceUrl).toContain(`file-id=${ids.file}`);
    expect(snapshot.objects[1]?.sourceUrl).toContain(`page-id=${ids.page}`);
    expect(snapshot.objects[1]?.sourceUrl).toContain(`selection=${ids.board}`);
    expect(transport).toHaveBeenCalledWith(
      expect.stringContaining("/get-file"),
      expect.objectContaining({ body: JSON.stringify({ id: ids.file }) }),
    );
  });

  it.each([
    {},
    { pages: [] },
    { pages: [], pagesIndex: [] },
    { pages: [ids.page], pagesIndex: {} },
    {
      pages: [ids.page],
      pagesIndex: { [ids.page]: { id: ids.page, objects: [] } },
    },
    { pages: [], pagesIndex: {}, components: [] },
    {
      pages: [ids.page],
      pagesIndex: {
        [ids.page]: { id: ids.page, name: "Page", objects: {}, flows: [] },
      },
    },
  ])(
    "rejects malformed or unresolved required collections: %j",
    async (data) => {
      await expect(
        createPenpotProvider("https://design.example", "secret", async () =>
          Response.json({ ...fileFixture(), data }),
        ).readFile(ids.file),
      ).rejects.toMatchObject({ code: "penpot_invalid_response" });
    },
  );

  it("accepts genuinely empty designs without optional flows or components", async () => {
    const file = { ...fileFixture(), data: { pages: [], pagesIndex: {} } };
    const snapshot = await createPenpotProvider(
      "https://design.example",
      "secret",
      async () => Response.json(file),
    ).readFile(ids.file);
    expect(snapshot.objects).toHaveLength(1);
  });

  it.each([
    { revn: -1 },
    { vern: "8" },
    { modifiedAt: "yesterday" },
    { id: ids.library },
    { name: null },
  ])("rejects invalid file provenance: %j", async (fields) => {
    await expect(
      createPenpotProvider("https://design.example", "secret", async () =>
        Response.json({ ...fileFixture(), ...fields }),
      ).readFile(ids.file),
    ).rejects.toMatchObject({ code: "penpot_invalid_response" });
  });
  it.each([
    [
      { id: "00000000-0000-0000-0000-000000000000", fullname: "Anonymous" },
      "penpot_credential_revoked",
    ],
    [{ id: "not-an-id", fullname: "Owner" }, "penpot_invalid_response"],
    [{ id: "11111111-1111-4111-8111-111111111111" }, "penpot_invalid_response"],
    [null, "penpot_invalid_response"],
  ])("rejects anonymous or malformed profiles: %j", async (profile, code) => {
    await expect(
      createPenpotProvider("https://design.example", "secret", async () =>
        Response.json(profile),
      ).testConnection(),
    ).rejects.toMatchObject({ name: "PenpotError", code });
  });

  it.each([
    "https://user:secret@example.com",
    "https://example.com?token=secret",
    "https://example.com#secret",
    "file:///secret",
    "not a URL",
    "https://example.com?",
    "https://example.com#",
  ])("rejects unsafe base URLs without disclosing input: %s", (url) => {
    expect(() => createPenpotProvider(url, "secret")).toThrow(PenpotError);
    try {
      createPenpotProvider(url, "secret");
    } catch (error) {
      expect(String(error)).not.toContain("secret");
      expect(String(error)).not.toContain(url);
    }
  });

  it.each([
    [401, "penpot_credential_revoked"],
    [403, "penpot_credential_revoked"],
    [404, "penpot_unavailable"],
    [429, "penpot_rate_limited"],
    [500, "penpot_unavailable"],
    [302, "penpot_unavailable"],
  ])("sanitizes HTTP %i", async (status, code) => {
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => new Response("secret https://private.example", { status }),
      ).testConnection(),
    ).rejects.toMatchObject({
      code,
      message: expect.not.stringMatching(/secret|https:/),
    });
  });

  it("sanitizes transport failures and malformed JSON", async () => {
    await expect(
      createPenpotProvider("https://design.example", "secret", async () => {
        throw new Error("secret https://private.example");
      }).testConnection(),
    ).rejects.toMatchObject({
      code: "penpot_unavailable",
      message: expect.not.stringMatching(/secret|https:/),
    });
    await expect(
      createPenpotProvider(
        "https://design.example",
        "secret",
        async () => new Response("secret not JSON"),
      ).testConnection(),
    ).rejects.toMatchObject({ code: "penpot_invalid_response" });
  });
  it("identifies a PAT profile through the prefixed JSON RPC endpoint", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: "11111111-1111-4111-8111-111111111111",
        fullname: "Design Owner",
      }),
    );
    const provider = createPenpotProvider(
      "https://design.example/penpot",
      "private-pat",
      transport,
    );
    await expect(provider.testConnection()).resolves.toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Design Owner",
    });
    expect(transport).toHaveBeenCalledWith(
      "https://design.example/penpot/api/main/methods/get-profile",
      {
        method: "POST",
        redirect: "error",
        signal: expect.any(AbortSignal),
        headers: {
          Authorization: "Token private-pat",
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Client": "concord",
        },
        body: "{}",
      },
    );
  });

  it("extracts boards, child elements, text copy, and palette into a prompt-ready design brief", () => {
    const input = {
      sourceName: "test2 Starter Design",
      fileId: ids.file,
      snapshotId: ids.snapshot,
      revision: "[3,1]",
      preferredObjectIds: ["board-1", "nested-board"],
      document: {
        data: {
          pagesIndex: {
            "page-1": {
              name: "Page 1",
              objects: {
                "00000000-0000-0000-0000-000000000000": {
                  type: "frame",
                  name: "Root Frame",
                },
                "board-1": {
                  type: "frame",
                  name: "Todo card",
                  parentId: "00000000-0000-0000-0000-000000000000",
                  width: 207,
                  height: 139,
                  fills: [{ fillColor: "#FFFFFF", fillOpacity: 1 }],
                },
                "rect-1": {
                  type: "rect",
                  name: "Header bar",
                  parentId: "board-1",
                  width: 47,
                  height: 14,
                  fills: [{ fillColor: "#143aae", fillOpacity: 1 }],
                },
                "nested-board": {
                  type: "frame",
                  name: "Nested board",
                  parentId: "board-1",
                },
                "text-1": {
                  type: "text",
                  name: "Task 1",
                  parentId: "board-1",
                  width: 26,
                  height: 12,
                  content: {
                    type: "root",
                    children: [
                      {
                        type: "paragraph-set",
                        children: [
                          { type: "paragraph", children: [{ text: "Task 1" }] },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    };
    const brief = extractPenpotDesignBrief(input);
    const full = extractPenpotDesignBrief({
      ...input,
      includeNestedBoards: true,
    });
    expect(full.boards).toContainEqual(
      expect.objectContaining({ id: "nested-board", linked: true }),
    );
    expect(brief.boards).toHaveLength(1);
    expect(brief.boards[0]).toMatchObject({
      id: "board-1",
      name: "Todo card",
      width: 207,
      height: 139,
      linked: true,
      texts: ["Task 1"],
    });
    expect(brief.palette).toEqual(["#ffffff", "#143aae"]);
    const prompt = formatDesignBriefsForPrompt([brief]);
    expect(prompt).toContain('[LINKED TO STORY] Board "Todo card"');
    expect(prompt).toContain('"Task 1"');
    expect(prompt).toContain("#143aae");
    const manyBoards = {
      ...brief,
      boards: Array.from({ length: 13 }, (_, index) => ({
        ...brief.boards[0]!,
        name: `Board ${index + 1}`,
      })),
    };
    expect(formatDesignBriefsForPrompt([manyBoards])).not.toContain(
      'Board "Board 13"',
    );
    expect(formatDesignBriefsForPrompt([manyBoards], { full: true })).toContain(
      'Board "Board 13"',
    );
  });
});
