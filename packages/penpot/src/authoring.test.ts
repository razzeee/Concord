import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  applyPenpotBoardRpc,
  connectPenpotAuthoring,
  designBoardCode,
  sanitizeDesignBoard,
  type DesignBoard,
} from "./authoring.js";

const target = {
  fileId: randomUUID(),
  pageId: randomUUID(),
  operationId: randomUUID(),
};
const design: DesignBoard = {
  name: "Checkout",
  width: 400,
  height: 300,
  fill: "#ffffff",
  elements: [
    {
      kind: "text",
      name: "Title",
      text: "Review your order",
      fontSize: 24,
      x: 20,
      y: 20,
      width: 360,
      height: 40,
      fill: "#222222",
    },
    {
      kind: "rectangle",
      name: "Continue button",
      x: 20,
      y: 220,
      width: 360,
      height: 50,
      fill: "#58705b",
    },
  ],
};

function fixture() {
  const data = new Map<string, string>();
  const shapes = new Map<string, ReturnType<typeof shape>>();
  let failText = false;
  const shape = (type: string) => {
    const value = {
      width: 0,
      height: 0,
      name: "",
      id: randomUUID(),
      type,
      x: 0,
      y: 0,
      hidden: false,
      opacity: 1,
      rotation: 0,
      children: [] as { type: string }[],
      fills: [] as { fillColor: string; fillOpacity: number }[],
      resize(width: number, height: number) {
        value.width = width;
        value.height = height;
      },
      appendChild(child: { type: string }) {
        value.children.push(child);
      },
    };
    shapes.set(value.id, value);
    return value;
  };
  const penpot = {
    currentFile: { id: target.fileId },
    currentPage: {
      id: target.pageId,
      getSharedPluginData: (ns: string, key: string) =>
        data.get(`${ns}:${key}`),
      setSharedPluginData: (ns: string, key: string, value: string) =>
        data.set(`${ns}:${key}`, value),
      getShapeById: (id: string) => shapes.get(id),
    },
    createBoard: () => shape("board"),
    createRectangle: () => shape("rectangle"),
    createText: (characters: string) => {
      if (failText) throw new Error("Font unavailable");
      return Object.assign(shape("text"), { characters });
    },
  };
  return {
    penpot,
    shapes,
    data,
    failText: () => {
      failText = true;
    },
    run: (board = design) =>
      runInNewContext(
        `(function(){${designBoardCode(target, board).code}})()`,
        { penpot },
      ),
  };
}

it("identifies Werkli when initializing the Penpot MCP connection", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 403 }));
  try {
    await expect(
      connectPenpotAuthoring({
        url: "https://penpot.example.test/mcp",
        expectedMcpVersion: "1.0.0",
        authorize: async () => {},
      }),
    ).rejects.toMatchObject({ code: "penpot_authoring_unavailable" });
    const [input] = request.mock.calls[0]!;
    expect(await new Request(input).json()).toMatchObject({
      method: "initialize",
      params: { clientInfo: { name: "werkli-design-authoring" } },
    });
  } finally {
    request.mockRestore();
  }
});

describe("Penpot native board authoring program", () => {
  it("creates editable board, text and rectangles; repeated delivery returns the same objects", () => {
    const f = fixture();
    const board = { ...design, name: '"}); throw new Error("injected"); //' };
    const result = f.run(board);
    expect(f.shapes.get(result.boardId)!.name).toBe(board.name);
    expect(result.shapeIds).toHaveLength(2);
    expect(
      f.shapes.get(result.boardId)!.children.map((shape) => shape.type),
    ).toEqual(["text", "rectangle"]);
    expect(f.run(board)).toEqual(result);
    const key = `operation-${target.operationId}`;
    f.data.set(`concord:${key}`, f.data.get(`werkli:${key}`)!);
    f.data.delete(`werkli:${key}`);
    expect(f.run(board)).toEqual(result);
    expect(f.shapes.size).toBe(3);
  });
  it("does not mutate a different focused file or page", () => {
    const f = fixture();
    f.penpot.currentPage.id = randomUUID();
    expect(() => f.run()).toThrow("penpot_target_changed");
    expect(f.shapes.size).toBe(0);
  });
  it("stops after partial writes instead of duplicating them on retry", () => {
    const f = fixture();
    f.failText();
    expect(() => f.run()).toThrow("Font unavailable");
    expect(() => f.run()).toThrow("penpot_operation_needs_reconciliation");
    expect(f.shapes.size).toBe(1);
    expect(
      JSON.parse(f.data.get(`werkli:operation-${target.operationId}`)!),
    ).toMatchObject({
      phase: "applying",
      boardId: [...f.shapes.keys()][0],
      shapeIds: [],
    });
  });
  it("refuses conflicting input and changes to an existing proposal", () => {
    const f = fixture();
    const result = f.run();
    expect(() => f.run({ ...design, name: "Other" })).toThrow(
      "penpot_operation_conflict",
    );
    f.shapes.get(result.boardId)!.name = "Edited manually";
    expect(() => f.run()).toThrow("penpot_proposal_changed");
  });
  it("rejects manual style edits on replay and accepts the restored board", () => {
    const f = fixture();
    const result = f.run();
    const board = f.shapes.get(result.boardId)!;
    const original = {
      opacity: board.opacity,
      hidden: board.hidden,
      rotation: board.rotation,
      fills: board.fills,
    };
    for (const edit of [
      { opacity: 0 },
      { hidden: true },
      { rotation: 10 },
      { fills: [{ fillColor: "#000000", fillOpacity: 1 }] },
    ]) {
      Object.assign(board, edit);
      expect(() => f.run(), JSON.stringify(edit)).toThrow(
        "penpot_proposal_changed",
      );
      Object.assign(board, original);
    }
    expect(f.run()).toEqual(result);
  });
  it("rejects invalid geometry before invoking the plugin", () => {
    expect(() =>
      designBoardCode(target, { ...design, width: Infinity }),
    ).toThrow("penpot_invalid_design");
    expect(() =>
      designBoardCode(target, {
        ...design,
        elements: [{ ...design.elements[0]!, x: -1 }],
      }),
    ).toThrow("penpot_invalid_design");
  });

  it("sanitizes slightly out-of-bounds LLM board JSON into valid Penpot boards", () => {
    const cleaned = sanitizeDesignBoard({
      name: "  Rubix Cube View  ",
      width: 1000,
      height: 700,
      fill: "#fff",
      elements: [
        {
          kind: "rect",
          name: "Overflow Card",
          x: 900,
          y: 650,
          width: 300,
          height: 200,
          fill: "#2563EB",
          borderRadius: 12,
        },
        {
          kind: "text",
          name: "Title",
          x: -10,
          y: 20,
          width: 200,
          height: 30,
          fill: "bad-color",
          text: "Play",
          fontSize: 18,
        },
      ],
    });
    expect(cleaned.name).toBe("Rubix Cube View");
    expect(cleaned.fill).toBe("#ffffff");
    expect(cleaned.elements).toHaveLength(2);
    expect(
      cleaned.elements[0]!.x + cleaned.elements[0]!.width,
    ).toBeLessThanOrEqual(1000);
    expect(
      cleaned.elements[0]!.y + cleaned.elements[0]!.height,
    ).toBeLessThanOrEqual(700);
    expect(cleaned.elements[1]!.x).toBe(0);
    expect(cleaned.elements[1]!.fill).toBe("#0f172a");
  });

  it("creates and replaces editable boards via direct Penpot RPC", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const existingBoardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      calls.push({ url: String(url), body });
      if (String(url).endsWith("/get-file")) {
        return new Response(
          JSON.stringify({
            id: target.fileId,
            projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            revn: 4,
            vern: 0,
            data: {
              pages: [target.pageId],
              pagesIndex: {
                [target.pageId]: {
                  objects: {
                    "00000000-0000-0000-0000-000000000000": {
                      id: "00000000-0000-0000-0000-000000000000",
                      type: "frame",
                    },
                    [existingBoardId]: {
                      id: existingBoardId,
                      type: "frame",
                      parentId: "00000000-0000-0000-0000-000000000000",
                      x: 50,
                      y: 60,
                      width: 400,
                      height: 300,
                    },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ revn: 5 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const created = await applyPenpotBoardRpc(
      {
        baseUrl: "http://penpot.test",
        token: "tok-1",
        fileId: target.fileId,
        board: design,
      },
      fakeFetch,
    );
    expect(created.revn).toBe(5);
    expect(created.shapeIds).toHaveLength(2);
    const updateChanges = calls[1]!.body.changes as Array<
      Record<string, unknown>
    >;
    expect(updateChanges[0]!.type).toBe("add-obj");
    // Positioned cleanly to the right of existingBoardId (50 + 400 + 120 = 570)
    expect((updateChanges[0]!.obj as Record<string, unknown>).x).toBe(570);

    calls.length = 0;
    await expect(
      applyPenpotBoardRpc(
        {
          baseUrl: "http://penpot.test",
          token: "tok-1",
          fileId: target.fileId,
          board: design,
          replaceBoardId: crypto.randomUUID(),
        },
        fakeFetch,
      ),
    ).rejects.toThrow("penpot_board_missing");
    expect(calls).toHaveLength(1);
    calls.length = 0;
    await applyPenpotBoardRpc(
      {
        baseUrl: "http://penpot.test",
        token: "tok-1",
        fileId: target.fileId,
        board: design,
        replaceBoardId: existingBoardId,
      },
      fakeFetch,
    );
    const replaceChanges = calls[1]!.body.changes as Array<
      Record<string, unknown>
    >;
    expect(replaceChanges[0]).toMatchObject({
      type: "del-obj",
      id: existingBoardId,
    });
    // Preserves replaced board's canvas origin (50, 60)
    expect((replaceChanges[1]!.obj as Record<string, unknown>).x).toBe(50);
    expect((replaceChanges[1]!.obj as Record<string, unknown>).y).toBe(60);
  });
});
