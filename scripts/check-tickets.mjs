import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const statuses = new Set([
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
  "completed",
  "claimed",
  "resolved",
]);

function blockers(value) {
  if (value === undefined || /^None\b/.test(value)) return [];
  return value.split(/;\s*|,\s*(?=\d+(?:\s*[:,]|$))/).map((part) => {
    const match = part.match(/^(?:`|\[(?:Issue #)?)?(\d+)(?=:|\]|$)/);
    if (!match) throw new Error(`Invalid blocker: ${part}`);
    return Number(match[1]);
  });
}

export function frontier(files) {
  const tickets = new Map();
  for (const [file, text] of files) {
    const heading = text.match(/^# (\d+)[:.] (.+)/);
    if (!heading || !file.startsWith(`${heading[1]}-`) || !Number(heading[1]))
      throw new Error(`${file}: expected matching ticket number in heading`);
    const id = Number(heading[1]);
    if (tickets.has(id)) throw new Error(`${file}: duplicate ticket ${id}`);
    const metadata = text.split(/^## Comments\b/m, 1)[0].replaceAll("**", "");
    const field = (name) =>
      metadata.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "m"))?.[1].trim();
    const status = field("Status");
    if (!statuses.has(status))
      throw new Error(`${file}: invalid status ${status}`);
    tickets.set(id, {
      title: heading[0].slice(2),
      status,
      requires: field("External prerequisites"),
      dependencies: blockers(field("Blocked by")),
    });
  }
  const checked = new Set();
  function visit(id, path) {
    if (checked.has(id)) return;
    if (path.includes(id))
      throw new Error(`Dependency cycle: ${[...path, id].join(" -> ")}`);
    const ticket = tickets.get(id);
    if (!ticket)
      throw new Error(`Ticket ${path.at(-1)} has missing blocker ${id}`);
    for (const dependency of ticket.dependencies)
      visit(dependency, [...path, id]);
    checked.add(id);
  }
  for (const id of tickets.keys()) visit(id, []);
  return [...tickets.values()].filter(
    (ticket) =>
      ticket.status === "ready-for-agent" &&
      ticket.dependencies.every((id) =>
        ["completed", "resolved"].includes(tickets.get(id).status),
      ),
  );
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..", ".scratch");
  const features = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const requested = process.argv.slice(2);
  for (const feature of requested.length ? requested : features) {
    try {
      if (!features.includes(feature)) throw new Error("Unknown feature");
      const directory = join(root, feature, "issues");
      if (
        !requested.length &&
        !readdirSync(join(root, feature)).includes("issues")
      )
        continue;
      const files = readdirSync(directory)
        .filter((name) => name.endsWith(".md"))
        .sort();
      if (!files.length) throw new Error("No tickets found");
      const ready = frontier(
        files.map((file) => [
          file,
          readFileSync(join(directory, file), "utf8"),
        ]),
      );
      console.log(
        `${feature}: ${ready.length} of ${files.length} tickets unblocked by dependencies`,
      );
      for (const ticket of ready)
        console.log(
          `  ${ticket.title}${ticket.requires ? ` (requires: ${ticket.requires})` : ""}`,
        );
    } catch (error) {
      console.error(`${feature}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
