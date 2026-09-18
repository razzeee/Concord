import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { designBoardCode, type DesignBoard } from "./authoring.js";

const target = { fileId: randomUUID(), pageId: randomUUID(), operationId: randomUUID() };
const design: DesignBoard = { name: "Checkout", width: 400, height: 300, fill: "#ffffff", elements: [
  { kind: "text", name: "Title", text: "Review your order", fontSize: 24, x: 20, y: 20, width: 360, height: 40, fill: "#222222" },
  { kind: "rectangle", name: "Continue button", x: 20, y: 220, width: 360, height: 50, fill: "#58705b" },
] };

function fixture() {
  const data = new Map<string, string>();
  const shapes = new Map<string, any>();
  let failText = false;
  const shape = (type: string) => {
    const value: any = { id: randomUUID(), type, x: 0, y: 0, hidden: false, opacity: 1, rotation: 0, children: [], fills: [],
      resize(width: number, height: number) { value.width = width; value.height = height; },
      appendChild(child: any) { value.children.push(child); },
    };
    shapes.set(value.id, value); return value;
  };
  const penpot = {
    currentFile: { id: target.fileId },
    currentPage: { id: target.pageId, getSharedPluginData: (ns: string, key: string) => data.get(`${ns}:${key}`), setSharedPluginData: (ns: string, key: string, value: string) => data.set(`${ns}:${key}`, value), getShapeById: (id: string) => shapes.get(id) },
    createBoard: () => shape("board"), createRectangle: () => shape("rectangle"),
    createText: (characters: string) => { if (failText) throw new Error("Font unavailable"); return Object.assign(shape("text"), { characters }); },
  };
  return { penpot, shapes, data, failText: () => { failText = true; }, run: (board = design) => runInNewContext(`(function(){${designBoardCode(target, board).code}})()`, { penpot }) };
}

describe("Penpot native board authoring program", () => {
  it("creates editable board, text and rectangles; repeated delivery returns the same objects", () => {
    const f = fixture(); const result = f.run();
    expect(result.shapeIds).toHaveLength(2);
    expect(f.shapes.get(result.boardId).children.map((shape: any) => shape.type)).toEqual(["text", "rectangle"]);
    expect(f.run()).toEqual(result);
    expect(f.shapes.size).toBe(3);
  });
  it("does not mutate a different focused file or page", () => {
    const f = fixture(); f.penpot.currentPage.id = randomUUID();
    expect(() => f.run()).toThrow("penpot_target_changed"); expect(f.shapes.size).toBe(0);
  });
  it("stops after partial writes instead of duplicating them on retry", () => {
    const f = fixture(); f.failText(); expect(() => f.run()).toThrow("Font unavailable");
    expect(() => f.run()).toThrow("penpot_operation_needs_reconciliation");
    expect(f.shapes.size).toBe(1);
    expect(JSON.parse(f.data.get(`concord:operation-${target.operationId}`)!)).toMatchObject({ phase: "applying", boardId: [...f.shapes.keys()][0], shapeIds: [] });
  });
  it("refuses conflicting input and changes to an existing proposal", () => {
    const f = fixture(); const result = f.run();
    expect(() => f.run({ ...design, name: "Other" })).toThrow("penpot_operation_conflict");
    f.shapes.get(result.boardId).name = "Edited manually";
    expect(() => f.run()).toThrow("penpot_proposal_changed");
  });
  it("treats model text as data rather than executable plugin code", () => {
    const f = fixture(); const text = '"}); throw new Error("injected"); //';
    const result = f.run({ ...design, name: text });
    expect(f.shapes.get(result.boardId).name).toBe(text);
  });
  it.each(["opacity", "hidden", "rotation", "fills"])("detects changed %s before reporting a replay", (property) => {
    const f = fixture(); const result = f.run();
    const board = f.shapes.get(result.boardId);
    if (property === "opacity") board.opacity = 0;
    if (property === "hidden") board.hidden = true;
    if (property === "rotation") board.rotation = 10;
    if (property === "fills") board.fills.push({ fillColor: "#000000", fillOpacity: 1 });
    expect(() => f.run()).toThrow("penpot_proposal_changed");
  });
  it("rejects invalid geometry before invoking the plugin", () => {
    expect(() => designBoardCode(target, { ...design, width: Infinity })).toThrow("penpot_invalid_design");
    expect(() => designBoardCode(target, { ...design, elements: [{ ...design.elements[0]!, x: -1 }] })).toThrow("penpot_invalid_design");
  });
});
