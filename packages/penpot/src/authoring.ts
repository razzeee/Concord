import { createHash } from "node:crypto";
import type { Penpot } from "@penpot/plugin-types";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface DesignBoard {
  name: string;
  width: number;
  height: number;
  fill: string;
  elements: Array<{ kind: "rectangle" | "text"; name: string; x: number; y: number; width: number; height: number; fill: string; text?: string; fontSize?: number }>;
}
export interface DesignTarget { fileId: string; pageId: string; operationId: string }
export interface AppliedDesign extends DesignTarget { boardId: string; shapeIds: string[]; requestChecksum: string }

export class PenpotAuthoringError extends Error {
  constructor(public readonly code: string) { super(code); }
}

function validate(target: DesignTarget, board: DesignBoard) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const size = (value: number) => Number.isFinite(value) && value > 0 && value <= 8192;
  const name = (value: string) => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
  const color = (value: string) => /^#[a-f0-9]{6}$/i.test(value);
  if (![target.fileId, target.pageId, target.operationId].every(value => uuid.test(value))
    || !name(board.name) || !size(board.width) || !size(board.height) || !color(board.fill)
    || !Array.isArray(board.elements) || !board.elements.length || board.elements.length > 200
    || board.elements.some(element => !["rectangle", "text"].includes(element.kind) || !name(element.name)
      || !size(element.width) || !size(element.height) || !color(element.fill)
      || !Number.isFinite(element.x) || !Number.isFinite(element.y) || element.x < 0 || element.y < 0
      || element.x + element.width > board.width || element.y + element.height > board.height
      || (element.kind === "text" && (typeof element.text !== "string" || !element.text.trim() || element.text.length > 10_000
        || !element.fontSize || !size(element.fontSize) || element.fontSize > 256)))) throw new PenpotAuthoringError("penpot_invalid_design");
}

/** Self-contained code executed in the official plugin, not on the Concord host.
 * The page marker is a reconciliation aid; server persistence must be verified
 * separately through the read connector before an iteration can be kept.
 */
function applyBoard(penpot: Penpot, input: { target: DesignTarget; board: DesignBoard; requestChecksum: string }): AppliedDesign {
  const { target, board: plan, requestChecksum } = input;
  const page = penpot.currentPage;
  if (penpot.currentFile?.id !== target.fileId || page?.id !== target.pageId) throw new Error("penpot_target_changed");
  const key = `operation-${target.operationId}`;
  const existing = page.getSharedPluginData("concord", key);
  if (existing) {
    const saved = JSON.parse(existing);
    if (saved.requestChecksum !== requestChecksum) throw new Error("penpot_operation_conflict");
    if (saved.phase !== "applied") throw new Error("penpot_operation_needs_reconciliation");
    const board = page.getShapeById(saved.boardId);
    if (!board || board.type !== "board" || board.name !== plan.name || board.width !== plan.width || board.height !== plan.height
      || board.children.length !== plan.elements.length || saved.shapeIds.length !== plan.elements.length
      || board.hidden || board.opacity !== 1 || board.rotation !== 0 || board.fills.length !== 1
      || board.fills[0]?.fillOpacity !== 1 || board.fills[0]?.fillColor?.toLowerCase() !== plan.fill.toLowerCase()) throw new Error("penpot_proposal_changed");
    for (let index = 0; index < plan.elements.length; index++) {
      const expected = plan.elements[index]!;
      const shape = board.children.find(child => child.id === saved.shapeIds[index]);
      if (!shape || shape.type !== expected.kind || shape.name !== expected.name || shape.width !== expected.width || shape.height !== expected.height
        || shape.hidden || shape.opacity !== 1 || shape.rotation !== 0 || shape.x !== board.x + expected.x || shape.y !== board.y + expected.y
        || !Array.isArray(shape.fills) || shape.fills.length !== 1 || shape.fills[0]?.fillOpacity !== 1 || shape.fills[0]?.fillColor?.toLowerCase() !== expected.fill.toLowerCase()
        || (shape.type === "text" && (shape.characters !== expected.text || shape.fontSize !== String(expected.fontSize)))) throw new Error("penpot_proposal_changed");
    }
    return { ...target, boardId: saved.boardId, shapeIds: saved.shapeIds, requestChecksum };
  }
  // Write before creating any shape. Never automatically replay a partial write.
  page.setSharedPluginData("concord", key, JSON.stringify({ phase: "applying", requestChecksum }));
  const board = penpot.createBoard();
  const shapeIds: string[] = [];
  page.setSharedPluginData("concord", key, JSON.stringify({ phase: "applying", requestChecksum, boardId: board.id, shapeIds }));
  board.name = plan.name;
  board.resize(plan.width, plan.height);
  board.fills = [{ fillColor: plan.fill, fillOpacity: 1 }];
  for (const element of plan.elements) {
    const shape = element.kind === "text" ? penpot.createText(element.text!) : penpot.createRectangle();
    if (!shape) throw new Error("penpot_shape_creation_failed");
    shapeIds.push(shape.id);
    page.setSharedPluginData("concord", key, JSON.stringify({ phase: "applying", requestChecksum, boardId: board.id, shapeIds }));
    board.appendChild(shape);
    shape.name = element.name;
    shape.resize(element.width, element.height);
    shape.x = board.x + element.x;
    shape.y = board.y + element.y;
    shape.fills = [{ fillColor: element.fill, fillOpacity: 1 }];
    if (shape.type === "text") shape.fontSize = String(element.fontSize);
  }
  if (penpot.currentFile?.id !== target.fileId || penpot.currentPage?.id !== target.pageId) throw new Error("penpot_target_changed");
  const result = { ...target, boardId: board.id, shapeIds, requestChecksum };
  page.setSharedPluginData("concord", key, JSON.stringify({ phase: "applied", ...result }));
  return result;
}

export function designBoardCode(target: DesignTarget, board: DesignBoard) {
  validate(target, board);
  const requestChecksum = createHash("sha256").update(JSON.stringify({ target, board })).digest("hex");
  return { requestChecksum, code: `return (${applyBoard.toString()})(penpot, JSON.parse(${JSON.stringify(JSON.stringify({ target, board, requestChecksum }))}));` };
}

export async function connectPenpotAuthoring(options: { url: string; expectedMcpVersion: string; headers?: Record<string, string>; authorize: (target: DesignTarget) => Promise<void> }) {
  const url = new URL(options.url);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) throw new PenpotAuthoringError("penpot_invalid_connection");
  const client = new Client({ name: "concord-design-authoring", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: options.headers, redirect: "error" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const response = await fetch(request, { redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]) });
      if (!response.body) return response;
      let bytes = 0;
      const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > 20_000_000) controller.error(new PenpotAuthoringError("penpot_response_too_large"));
        else controller.enqueue(chunk);
      } }));
      const headers = new Headers(response.headers); headers.delete("content-encoding"); headers.delete("content-length");
      return new Response(limited, { status: response.status, statusText: response.statusText, headers });
    },
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
  });
  try {
    await client.connect(transport);
    if (client.getServerVersion()?.version !== options.expectedMcpVersion) throw new PenpotAuthoringError("penpot_mcp_version_mismatch");
    const tools = await client.listTools();
    if (!["execute_code", "export_shape"].every(name => tools.tools.some(tool => tool.name === name))) throw new PenpotAuthoringError("penpot_authoring_tools_missing");
  } catch (error) {
    await transport.close().catch(() => {});
    if (error instanceof PenpotAuthoringError) throw error;
    throw new PenpotAuthoringError("penpot_authoring_unavailable");
  }
  return {
    async createBoard(target: DesignTarget, board: DesignBoard): Promise<AppliedDesign> {
      await options.authorize(target);
      const prepared = designBoardCode(target, board);
      try {
        const response = await client.callTool({ name: "execute_code", arguments: { code: prepared.code } });
        if (response.isError || !Array.isArray(response.content)) throw new Error();
        const content = response.content.find(part => part.type === "text");
        if (!content || typeof content.text !== "string" || content.text.length > 100_000) throw new Error();
        const result = JSON.parse(content.text).result as AppliedDesign;
        const uuid = /^[0-9a-f-]{36}$/i;
        if (!result || result.fileId !== target.fileId || result.pageId !== target.pageId || result.operationId !== target.operationId
          || result.requestChecksum !== prepared.requestChecksum || !uuid.test(result.boardId) || !Array.isArray(result.shapeIds)
          || result.shapeIds.length !== board.elements.length || new Set(result.shapeIds).size !== result.shapeIds.length || !result.shapeIds.every(id => uuid.test(id))) throw new Error();
        return result;
      } catch { throw new PenpotAuthoringError("penpot_authoring_needs_reconciliation"); }
    },
    async preview(target: DesignTarget, boardId: string): Promise<Buffer> {
      await options.authorize(target);
      if (!/^[0-9a-f-]{36}$/i.test(boardId)) throw new PenpotAuthoringError("penpot_invalid_board");
      try {
        // Export in the same plugin invocation as the target check.
        const code = `if (penpot.currentFile?.id !== ${JSON.stringify(target.fileId)} || penpot.currentPage?.id !== ${JSON.stringify(target.pageId)}) throw new Error("penpot_target_changed"); const board = penpot.currentPage.getShapeById(${JSON.stringify(boardId)}); if (!board || board.type !== "board") throw new Error("penpot_board_missing"); return Array.from(await board.export({type: "png", scale: 1}));`;
        const response = await client.callTool({ name: "execute_code", arguments: { code } });
        if (response.isError || !Array.isArray(response.content)) throw new Error();
        const text = response.content.find(part => part.type === "text");
        if (!text || typeof text.text !== "string" || text.text.length > 20_000_000) throw new Error();
        const bytes: unknown = JSON.parse(text.text).result;
        if (!Array.isArray(bytes) || bytes.length > 4_000_000 || !bytes.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) throw new Error();
        const png = Buffer.from(bytes);
        if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error();
        return png;
      } catch { throw new PenpotAuthoringError("penpot_preview_unavailable"); }
    },
    close: () => client.close(),
  };
}
