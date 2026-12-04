// JSON.parse discards duplicate keys. Reject them before interpreting protected
// reports, and cap nesting before a recursive schema can consume the object.
export function parseCommandJson(text: string): unknown {
  let offset = 0;
  const whitespace = () => {
    while (/\s/.test(text[offset] ?? "") && offset < text.length) offset++;
  };
  const string = () => {
    const start = offset++;
    while (offset < text.length) {
      const character = text[offset++];
      if (character === "\\") offset++;
      else if (character === '"')
        return JSON.parse(text.slice(start, offset)) as string;
    }
    throw new Error("command_json_invalid");
  };
  const value = (depth: number): void => {
    if (depth > 32) throw new Error("command_json_invalid");
    whitespace();
    if (text[offset] === '"') {
      string();
      return;
    }
    if (text[offset] === "{" || text[offset] === "[") {
      const object = text[offset++] === "{",
        end = object ? "}" : "]",
        keys = new Set<string>();
      whitespace();
      if (text[offset] === end) {
        offset++;
        return;
      }
      while (offset < text.length) {
        whitespace();
        if (object) {
          if (text[offset] !== '"') throw new Error("command_json_invalid");
          const key = string();
          if (keys.has(key)) throw new Error("command_json_invalid");
          keys.add(key);
          whitespace();
          if (text[offset++] !== ":") throw new Error("command_json_invalid");
        }
        value(depth + 1);
        whitespace();
        if (text[offset] === end) {
          offset++;
          return;
        }
        if (text[offset++] !== ",") throw new Error("command_json_invalid");
      }
      throw new Error("command_json_invalid");
    }
    const start = offset;
    while (offset < text.length && !/[\s,\]}]/.test(text[offset]!)) offset++;
    if (offset === start) throw new Error("command_json_invalid");
  };
  value(0);
  whitespace();
  if (offset !== text.length) throw new Error("command_json_invalid");
  return JSON.parse(text);
}
