import { createHash } from "node:crypto";
import type { Penpot } from "@penpot/plugin-types";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface DesignBoardElement {
  kind: "rectangle" | "text";
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  text?: string;
  fontSize?: number;
  fontWeight?: string | undefined;
  borderRadius?: number | undefined;
  stroke?: string | undefined;
  strokeWidth?: number | undefined;
}

export interface DesignBoard {
  name: string;
  width: number;
  height: number;
  fill: string;
  elements: DesignBoardElement[];
}
export interface DesignTarget {
  fileId: string;
  pageId: string;
  operationId: string;
}
export interface AppliedDesign extends DesignTarget {
  boardId: string;
  shapeIds: string[];
  requestChecksum: string;
}

export class PenpotAuthoringError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

function validate(target: DesignTarget, board: DesignBoard) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const size = (value: number) =>
    Number.isFinite(value) && value > 0 && value <= 8192;
  const name = (value: string) =>
    typeof value === "string" && value.trim().length > 0 && value.length <= 200;
  const color = (value: string) => /^#[a-f0-9]{6}$/i.test(value);
  if (
    ![target.fileId, target.pageId, target.operationId].every((value) =>
      uuid.test(value),
    ) ||
    !name(board.name) ||
    !size(board.width) ||
    !size(board.height) ||
    !color(board.fill) ||
    !Array.isArray(board.elements) ||
    !board.elements.length ||
    board.elements.length > 200 ||
    board.elements.some(
      (element) =>
        !["rectangle", "text"].includes(element.kind) ||
        !name(element.name) ||
        !size(element.width) ||
        !size(element.height) ||
        !color(element.fill) ||
        !Number.isFinite(element.x) ||
        !Number.isFinite(element.y) ||
        element.x < 0 ||
        element.y < 0 ||
        element.x + element.width > board.width ||
        element.y + element.height > board.height ||
        (element.kind === "text" &&
          (typeof element.text !== "string" ||
            !element.text.trim() ||
            element.text.length > 10_000 ||
            !element.fontSize ||
            !size(element.fontSize) ||
            element.fontSize > 256)),
    )
  )
    throw new PenpotAuthoringError("penpot_invalid_design");
}

/** Self-contained code executed in the official plugin, not on the Werkli host.
 * The page marker is a reconciliation aid; server persistence must be verified
 * separately through the read connector before an iteration can be kept.
 */
function applyBoard(
  penpot: Penpot,
  input: { target: DesignTarget; board: DesignBoard; requestChecksum: string },
): AppliedDesign {
  const { target, board: plan, requestChecksum } = input;
  const page = penpot.currentPage;
  if (penpot.currentFile?.id !== target.fileId || page?.id !== target.pageId)
    throw new Error("penpot_target_changed");
  const key = `operation-${target.operationId}`;
  const existing =
    page.getSharedPluginData("werkli", key) ||
    page.getSharedPluginData("concord", key);
  if (existing) {
    const saved = JSON.parse(existing);
    if (saved.requestChecksum !== requestChecksum)
      throw new Error("penpot_operation_conflict");
    if (saved.phase !== "applied")
      throw new Error("penpot_operation_needs_reconciliation");
    const board = page.getShapeById(saved.boardId);
    if (
      !board ||
      board.type !== "board" ||
      board.name !== plan.name ||
      board.width !== plan.width ||
      board.height !== plan.height ||
      board.children.length !== plan.elements.length ||
      saved.shapeIds.length !== plan.elements.length ||
      board.hidden ||
      board.opacity !== 1 ||
      board.rotation !== 0 ||
      board.fills.length !== 1 ||
      board.fills[0]?.fillOpacity !== 1 ||
      board.fills[0]?.fillColor?.toLowerCase() !== plan.fill.toLowerCase()
    )
      throw new Error("penpot_proposal_changed");
    for (let index = 0; index < plan.elements.length; index++) {
      const expected = plan.elements[index]!;
      const shape = board.children.find(
        (child) => child.id === saved.shapeIds[index],
      );
      if (
        !shape ||
        shape.type !== expected.kind ||
        shape.name !== expected.name ||
        shape.width !== expected.width ||
        shape.height !== expected.height ||
        shape.hidden ||
        shape.opacity !== 1 ||
        shape.rotation !== 0 ||
        shape.x !== board.x + expected.x ||
        shape.y !== board.y + expected.y ||
        !Array.isArray(shape.fills) ||
        shape.fills.length !== 1 ||
        shape.fills[0]?.fillOpacity !== 1 ||
        shape.fills[0]?.fillColor?.toLowerCase() !==
          expected.fill.toLowerCase() ||
        (shape.type === "text" &&
          (shape.characters !== expected.text ||
            shape.fontSize !== String(expected.fontSize)))
      )
        throw new Error("penpot_proposal_changed");
    }
    return {
      ...target,
      boardId: saved.boardId,
      shapeIds: saved.shapeIds,
      requestChecksum,
    };
  }
  // Write before creating any shape. Never automatically replay a partial write.
  page.setSharedPluginData(
    "werkli",
    key,
    JSON.stringify({ phase: "applying", requestChecksum }),
  );
  const board = penpot.createBoard();
  const shapeIds: string[] = [];
  page.setSharedPluginData(
    "werkli",
    key,
    JSON.stringify({
      phase: "applying",
      requestChecksum,
      boardId: board.id,
      shapeIds,
    }),
  );
  board.name = plan.name;
  board.resize(plan.width, plan.height);
  board.fills = [{ fillColor: plan.fill, fillOpacity: 1 }];
  for (const element of plan.elements) {
    const shape =
      element.kind === "text"
        ? penpot.createText(element.text!)
        : penpot.createRectangle();
    if (!shape) throw new Error("penpot_shape_creation_failed");
    shapeIds.push(shape.id);
    page.setSharedPluginData(
      "werkli",
      key,
      JSON.stringify({
        phase: "applying",
        requestChecksum,
        boardId: board.id,
        shapeIds,
      }),
    );
    board.appendChild(shape);
    shape.name = element.name;
    shape.resize(element.width, element.height);
    shape.x = board.x + element.x;
    shape.y = board.y + element.y;
    shape.fills = [{ fillColor: element.fill, fillOpacity: 1 }];
    if (shape.type === "text") shape.fontSize = String(element.fontSize);
  }
  if (
    penpot.currentFile?.id !== target.fileId ||
    penpot.currentPage?.id !== target.pageId
  )
    throw new Error("penpot_target_changed");
  const result = { ...target, boardId: board.id, shapeIds, requestChecksum };
  page.setSharedPluginData(
    "werkli",
    key,
    JSON.stringify({ phase: "applied", ...result }),
  );
  return result;
}

export function designBoardCode(target: DesignTarget, board: DesignBoard) {
  validate(target, board);
  const requestChecksum = createHash("sha256")
    .update(JSON.stringify({ target, board }))
    .digest("hex");
  return {
    requestChecksum,
    code: `return (${applyBoard.toString()})(penpot, JSON.parse(${JSON.stringify(JSON.stringify({ target, board, requestChecksum }))}));`,
  };
}

export async function connectPenpotAuthoring(options: {
  url: string;
  expectedMcpVersion: string;
  headers?: Record<string, string>;
  authorize: (target: DesignTarget) => Promise<void>;
}) {
  const url = new URL(options.url);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new PenpotAuthoringError("penpot_invalid_connection");
  const client = new Client({
    name: "werkli-design-authoring",
    version: "1.0.0",
  });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      ...(options.headers ? { headers: options.headers } : {}),
      redirect: "error",
    },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const response = await fetch(request, {
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]),
      });
      if (!response.body) return response;
      let bytes = 0;
      const limited = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (bytes > 20_000_000)
              controller.error(
                new PenpotAuthoringError("penpot_response_too_large"),
              );
            else controller.enqueue(chunk);
          },
        }),
      );
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(limited, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  try {
    const connection: Omit<typeof transport, "sessionId"> = transport;
    await client.connect(connection);
    if (client.getServerVersion()?.version !== options.expectedMcpVersion)
      throw new PenpotAuthoringError("penpot_mcp_version_mismatch");
    const tools = await client.listTools();
    if (
      !["execute_code", "export_shape"].every((name) =>
        tools.tools.some((tool) => tool.name === name),
      )
    )
      throw new PenpotAuthoringError("penpot_authoring_tools_missing");
  } catch (error) {
    await transport.close().catch(() => {});
    if (error instanceof PenpotAuthoringError) throw error;
    throw new PenpotAuthoringError("penpot_authoring_unavailable");
  }
  return {
    async createBoard(
      target: DesignTarget,
      board: DesignBoard,
    ): Promise<AppliedDesign> {
      await options.authorize(target);
      const prepared = designBoardCode(target, board);
      try {
        const response = await client.callTool({
          name: "execute_code",
          arguments: { code: prepared.code },
        });
        if (response.isError || !Array.isArray(response.content))
          throw new Error();
        const content = response.content.find((part) => part.type === "text");
        if (
          !content ||
          typeof content.text !== "string" ||
          content.text.length > 100_000
        )
          throw new Error();
        const result = JSON.parse(content.text).result as AppliedDesign;
        const uuid = /^[0-9a-f-]{36}$/i;
        if (
          !result ||
          result.fileId !== target.fileId ||
          result.pageId !== target.pageId ||
          result.operationId !== target.operationId ||
          result.requestChecksum !== prepared.requestChecksum ||
          !uuid.test(result.boardId) ||
          !Array.isArray(result.shapeIds) ||
          result.shapeIds.length !== board.elements.length ||
          new Set(result.shapeIds).size !== result.shapeIds.length ||
          !result.shapeIds.every((id) => uuid.test(id))
        )
          throw new Error();
        return result;
      } catch {
        throw new PenpotAuthoringError("penpot_authoring_needs_reconciliation");
      }
    },
    async preview(target: DesignTarget, boardId: string): Promise<Buffer> {
      await options.authorize(target);
      if (!/^[0-9a-f-]{36}$/i.test(boardId))
        throw new PenpotAuthoringError("penpot_invalid_board");
      try {
        // Export in the same plugin invocation as the target check.
        const code = `if (penpot.currentFile?.id !== ${JSON.stringify(target.fileId)} || penpot.currentPage?.id !== ${JSON.stringify(target.pageId)}) throw new Error("penpot_target_changed"); const board = penpot.currentPage.getShapeById(${JSON.stringify(boardId)}); if (!board || board.type !== "board") throw new Error("penpot_board_missing"); return Array.from(await board.export({type: "png", scale: 1}));`;
        const response = await client.callTool({
          name: "execute_code",
          arguments: { code },
        });
        if (response.isError || !Array.isArray(response.content))
          throw new Error();
        const text = response.content.find((part) => part.type === "text");
        if (
          !text ||
          typeof text.text !== "string" ||
          text.text.length > 20_000_000
        )
          throw new Error();
        const bytes: unknown = JSON.parse(text.text).result;
        if (
          !Array.isArray(bytes) ||
          bytes.length > 4_000_000 ||
          !bytes.every(
            (value) => Number.isInteger(value) && value >= 0 && value <= 255,
          )
        )
          throw new Error();
        const png = Buffer.from(bytes);
        if (
          !png
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        )
          throw new Error();
        return png;
      } catch {
        throw new PenpotAuthoringError("penpot_preview_unavailable");
      }
    },
    close: () => client.close(),
  };
}

function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function sanitizeDesignBoard(
  raw: unknown,
  fallbackName = "Story Mockup",
): DesignBoard {
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const name =
    typeof input.name === "string" && input.name.trim().length > 0
      ? input.name.trim().slice(0, 180)
      : fallbackName.trim().slice(0, 180) || "Story Mockup";
  const width = Math.max(
    240,
    Math.min(2400, Math.round(Number(input.width) || 1200)),
  );
  const height = Math.max(
    180,
    Math.min(3200, Math.round(Number(input.height) || 800)),
  );
  const fill = normalizeHexColor(input.fill, "#ffffff");
  const rawElements = Array.isArray(input.elements) ? input.elements : [];
  const elements: DesignBoardElement[] = [];

  for (const item of rawElements.slice(0, 200)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const kind =
      entry.kind === "text"
        ? "text"
        : entry.kind === "rectangle" || entry.kind === "rect"
          ? "rectangle"
          : null;
    if (!kind) continue;
    const elX = Math.max(
      0,
      Math.min(width - 4, Math.round(Number(entry.x) || 0)),
    );
    const elY = Math.max(
      0,
      Math.min(height - 4, Math.round(Number(entry.y) || 0)),
    );
    const maxW = Math.max(4, width - elX);
    const maxH = Math.max(4, height - elY);
    const elW = Math.max(
      4,
      Math.min(
        maxW,
        Math.round(Number(entry.width) || (kind === "text" ? 200 : 120)),
      ),
    );
    const elH = Math.max(
      4,
      Math.min(
        maxH,
        Math.round(Number(entry.height) || (kind === "text" ? 28 : 48)),
      ),
    );
    const elName =
      typeof entry.name === "string" && entry.name.trim().length > 0
        ? entry.name.trim().slice(0, 180)
        : kind === "text"
          ? "Text"
          : "Rectangle";
    const elFill = normalizeHexColor(
      entry.fill,
      kind === "text" ? "#0f172a" : "#e2e8f0",
    );

    if (kind === "text") {
      const text =
        typeof entry.text === "string" && entry.text.trim().length > 0
          ? entry.text.trim().slice(0, 10_000)
          : elName;
      const fontSize = Math.max(
        10,
        Math.min(96, Math.round(Number(entry.fontSize) || 16)),
      );
      const fontWeight =
        typeof entry.fontWeight === "string" &&
        /^(300|400|500|600|700|800|normal|bold)$/i.test(entry.fontWeight.trim())
          ? entry.fontWeight.trim()
          : undefined;
      elements.push({
        kind: "text",
        name: elName,
        x: elX,
        y: elY,
        width: elW,
        height: elH,
        fill: elFill,
        text,
        fontSize,
        fontWeight,
      });
    } else {
      const borderRadius = Number.isFinite(Number(entry.borderRadius))
        ? Math.max(0, Math.min(200, Math.round(Number(entry.borderRadius))))
        : undefined;
      const stroke =
        typeof entry.stroke === "string" &&
        /^#[0-9a-f]{3,6}$/i.test(entry.stroke.trim())
          ? normalizeHexColor(entry.stroke, "#cbd5e1")
          : undefined;
      const strokeWidth =
        stroke && Number.isFinite(Number(entry.strokeWidth))
          ? Math.max(1, Math.min(16, Math.round(Number(entry.strokeWidth))))
          : stroke
            ? 1
            : undefined;
      elements.push({
        kind: "rectangle",
        name: elName,
        x: elX,
        y: elY,
        width: elW,
        height: elH,
        fill: elFill,
        borderRadius,
        stroke,
        strokeWidth,
      });
    }
  }

  if (elements.length === 0) {
    elements.push(
      {
        kind: "rectangle",
        name: "Header",
        x: 0,
        y: 0,
        width,
        height: 64,
        fill: "#0f172a",
      },
      {
        kind: "text",
        name: "Title",
        x: 24,
        y: 20,
        width: Math.min(600, width - 48),
        height: 28,
        fill: "#ffffff",
        text: name,
        fontSize: 20,
        fontWeight: "700",
      },
    );
  }
  return { name, width, height, fill, elements };
}

export interface AppliedPenpotRpcBoard {
  fileId: string;
  projectId: string | null;
  pageId: string;
  boardId: string;
  boardName: string;
  shapeIds: string[];
  revn: number;
  sourceUrl: string;
}

const PENPOT_ROOT_FRAME_ID = "00000000-0000-0000-0000-000000000000";

function penpotBoxGeometry(
  x: number,
  y: number,
  width: number,
  height: number,
) {
  return {
    x,
    y,
    width,
    height,
    rotation: 0,
    selrect: {
      x,
      y,
      width,
      height,
      x1: x,
      y1: y,
      x2: x + width,
      y2: y + height,
    },
    points: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

export async function preparePenpotBoardRpc(
  input: {
    baseUrl: string;
    token: string;
    fileId: string;
    pageId?: string;
    board: DesignBoard;
    replaceBoardId?: string | undefined;
  },
  fetchImplementation: typeof fetch = fetch,
): Promise<{ board: AppliedPenpotRpcBoard; write: () => Promise<void> }> {
  const base = input.baseUrl.replace(/\/+$/, "");
  const headers = {
    Authorization: `Token ${input.token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const rpc = async (command: string, body: Record<string, unknown>) => {
    const response = await fetchImplementation(
      `${base}/api/rpc/command/${command}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (
        command === "update-file" &&
        [400, 401, 403, 404, 409, 422, 429].includes(response.status)
      )
        throw new PenpotAuthoringError("penpot_write_rejected");
      throw new PenpotAuthoringError(
        `penpot_rpc_${command}_failed_${response.status}`,
      );
    }
    return response.json() as Promise<Record<string, unknown>>;
  };

  const file = await rpc("get-file", { id: input.fileId });
  const data = (
    file.data && typeof file.data === "object" ? file.data : {}
  ) as Record<string, unknown>;
  const pages = Array.isArray(data.pages)
    ? data.pages.filter((p): p is string => typeof p === "string")
    : [];
  const pagesIndex = (
    data.pagesIndex && typeof data.pagesIndex === "object"
      ? data.pagesIndex
      : {}
  ) as Record<string, Record<string, unknown>>;
  const pageId = input.replaceBoardId
    ? pages.find((id) => {
        const objects = pagesIndex[id]?.objects as
          Record<string, { type?: string }> | undefined;
        return (
          input.replaceBoardId !== PENPOT_ROOT_FRAME_ID &&
          objects?.[input.replaceBoardId!]?.type === "frame"
        );
      })
    : input.pageId && pages.includes(input.pageId)
      ? input.pageId
      : pages[0];
  if (!pageId)
    throw new PenpotAuthoringError(
      input.replaceBoardId ? "penpot_board_missing" : "penpot_page_missing",
    );
  const page = pagesIndex[pageId] ?? {};
  const objects = (
    page.objects && typeof page.objects === "object" ? page.objects : {}
  ) as Record<string, Record<string, unknown>>;

  let originX = 100;
  let originY = 100;
  let replacingExisting = false;

  if (input.replaceBoardId && objects[input.replaceBoardId]) {
    const existing = objects[input.replaceBoardId]!;
    if (typeof existing.x === "number" && Number.isFinite(existing.x))
      originX = Math.round(existing.x);
    if (typeof existing.y === "number" && Number.isFinite(existing.y))
      originY = Math.round(existing.y);
    replacingExisting = true;
  } else {
    let maxRight = -Infinity;
    let firstTop = 100;
    for (const obj of Object.values(objects)) {
      if (
        obj.id === PENPOT_ROOT_FRAME_ID ||
        obj.type !== "frame" ||
        obj.parentId !== PENPOT_ROOT_FRAME_ID
      )
        continue;
      const x = typeof obj.x === "number" ? obj.x : 0;
      const y = typeof obj.y === "number" ? obj.y : 100;
      const w = typeof obj.width === "number" ? obj.width : 0;
      if (maxRight === -Infinity) firstTop = Math.round(y);
      maxRight = Math.max(maxRight, x + w);
    }
    if (maxRight !== -Infinity) {
      originX = Math.round(maxRight + 120);
      originY = firstTop;
    }
  }

  const board = sanitizeDesignBoard(input.board, input.board.name);
  const boardId = crypto.randomUUID();
  const shapeIds: string[] = [];
  const changes: Array<Record<string, unknown>> = [];

  if (replacingExisting && input.replaceBoardId) {
    changes.push({ type: "del-obj", id: input.replaceBoardId, pageId });
  }

  changes.push({
    type: "add-obj",
    id: boardId,
    pageId,
    frameId: PENPOT_ROOT_FRAME_ID,
    parentId: PENPOT_ROOT_FRAME_ID,
    obj: {
      id: boardId,
      name: board.name,
      type: "frame",
      ...penpotBoxGeometry(originX, originY, board.width, board.height),
      parentId: PENPOT_ROOT_FRAME_ID,
      frameId: PENPOT_ROOT_FRAME_ID,
      fills: [{ fillColor: board.fill, fillOpacity: 1 }],
      strokes: [],
      shapes: [],
    },
  });

  for (const element of board.elements) {
    const shapeId = crypto.randomUUID();
    shapeIds.push(shapeId);
    const absX = originX + element.x;
    const absY = originY + element.y;

    if (element.kind === "text") {
      changes.push({
        type: "add-obj",
        id: shapeId,
        pageId,
        frameId: boardId,
        parentId: boardId,
        obj: {
          id: shapeId,
          name: element.name,
          type: "text",
          ...penpotBoxGeometry(absX, absY, element.width, element.height),
          parentId: boardId,
          frameId: boardId,
          content: {
            type: "root",
            children: [
              {
                type: "paragraph-set",
                children: [
                  {
                    type: "paragraph",
                    children: [
                      {
                        text: element.text ?? element.name,
                        fillColor: element.fill,
                        fillOpacity: 1,
                        fontSize: String(element.fontSize ?? 16),
                        fontFamily: "sourcesanspro",
                        fontWeight: element.fontWeight ?? "400",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      });
    } else {
      const r = element.borderRadius ?? 0;
      const strokes = element.stroke
        ? [
            {
              strokeColor: element.stroke,
              strokeOpacity: 1,
              strokeWidth: element.strokeWidth ?? 1,
              strokeStyle: "solid",
              strokeAlignment: "inner",
            },
          ]
        : [];
      changes.push({
        type: "add-obj",
        id: shapeId,
        pageId,
        frameId: boardId,
        parentId: boardId,
        obj: {
          id: shapeId,
          name: element.name,
          type: "rect",
          ...penpotBoxGeometry(absX, absY, element.width, element.height),
          parentId: boardId,
          frameId: boardId,
          fills: [{ fillColor: element.fill, fillOpacity: 1 }],
          strokes,
          r1: r,
          r2: r,
          r3: r,
          r4: r,
        },
      });
    }
  }

  const revn = typeof file.revn === "number" ? file.revn : 0;
  const vern = typeof file.vern === "number" ? file.vern : 0;
  const projectId = typeof file.projectId === "string" ? file.projectId : null;
  const sourceUrl = projectId
    ? `${base}/#/workspace?project-id=${encodeURIComponent(projectId)}&file-id=${encodeURIComponent(input.fileId)}&page-id=${encodeURIComponent(pageId)}`
    : `${base}/#/workspace?file-id=${encodeURIComponent(input.fileId)}&page-id=${encodeURIComponent(pageId)}`;

  return {
    write: async () => {
      await rpc("update-file", {
        id: input.fileId,
        sessionId: crypto.randomUUID(),
        revn,
        vern,
        changes,
      });
    },
    board: {
      fileId: input.fileId,
      projectId,
      pageId,
      boardId,
      boardName: board.name,
      shapeIds,
      revn: revn + 1,
      sourceUrl: `${sourceUrl}&selection=${encodeURIComponent(boardId)}`,
    },
  };
}

export async function applyPenpotBoardRpc(
  input: Parameters<typeof preparePenpotBoardRpc>[0],
  fetchImplementation: typeof fetch = fetch,
) {
  const prepared = await preparePenpotBoardRpc(input, fetchImplementation);
  await prepared.write();
  return prepared.board;
}
