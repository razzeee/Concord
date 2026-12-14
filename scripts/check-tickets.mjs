import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const statuses = new Set([
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
  "completed",
  "unclaimed",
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

export function frontier(files, deferredFiles = []) {
  const deferred = new Set(
    deferredFiles.flatMap((file) => {
      const match = file.match(/^(\d+)-.*\.md$/);
      return match ? [Number(match[1])] : [];
    }),
  );
  const tickets = new Map();
  for (const [file, text] of files) {
    const heading = text.match(/^# (\d+)[:.] (.+)/);
    if (!heading || !file.startsWith(`${heading[1]}-`) || !Number(heading[1]))
      throw new Error(`${file}: expected matching ticket number in heading`);
    const id = Number(heading[1]);
    if (tickets.has(id)) throw new Error(`${file}: duplicate ticket ${id}`);
    const metadata = text.split(/^## Comments\b/m, 1)[0].replaceAll("**", "");
    const field = (name) => {
      const matches = [
        ...metadata.matchAll(new RegExp(`^${name}:[ \\t]*(.*)$`, "gm")),
      ];
      if (matches.length > 1) throw new Error(`${file}: duplicate ${name}`);
      return matches[0]?.[1].trim();
    };
    const status = field("Status");
    const type = field("Type");
    if (
      (type !== undefined || status === "unclaimed") &&
      !["research", "prototype", "grilling", "task"].includes(type)
    )
      throw new Error(`${file}: invalid Wayfinder type ${type}`);
    if (
      !statuses.has(status) ||
      (type && !["unclaimed", "claimed", "resolved"].includes(status))
    )
      throw new Error(`${file}: invalid status ${status}`);
    const classification = field("Classification") ?? "local-acceptance";
    if (
      !["local-acceptance", "live-qualification", "human-decision"].includes(
        classification,
      )
    )
      throw new Error(`${file}: invalid classification ${classification}`);
    const requires = field("External prerequisites");
    if (
      requires === "" ||
      (!requires &&
        (status === "ready-for-human" || classification !== "local-acceptance"))
    )
      throw new Error(`${file}: missing External prerequisites`);
    tickets.set(id, {
      title: heading[0].slice(2),
      unchecked: /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/m.test(metadata),
      status,
      requires,
      dependencies: blockers(field("Blocked by")),
      qualification: blockers(field("Qualification blocked by")),
    });
  }
  function validate(edges, label) {
    const checked = new Set();
    function visit(id, path) {
      if (deferred.has(id))
        throw new Error(
          path.length
            ? `Ticket ${path.at(-1)} has deferred blocker ${id}`
            : `Ticket ${id} is both active and deferred`,
        );
      if (checked.has(id)) return;
      if (path.includes(id))
        throw new Error(`${label} cycle: ${[...path, id].join(" -> ")}`);
      const ticket = tickets.get(id);
      if (!ticket)
        throw new Error(`Ticket ${path.at(-1)} has missing blocker ${id}`);
      for (const dependency of ticket[edges]) visit(dependency, [...path, id]);
      checked.add(id);
    }
    for (const id of tickets.keys()) visit(id, []);
  }
  validate("dependencies", "Dependency");
  validate("qualification", "Qualification");
  const all = [...tickets.values()];
  const done = (id) =>
    ["completed", "resolved"].includes(tickets.get(id).status);
  const ready = all.filter((ticket) => ticket.dependencies.every(done));
  const gates = all.flatMap((ticket) =>
    ticket.qualification
      .filter((id) => !done(id))
      .map((id) => ({
        title: ticket.title,
        blocker: tickets.get(id).title,
      })),
  );
  return {
    tickets,
    gates,
    complete:
      !gates.length &&
      all.every(({ status }) =>
        ["completed", "resolved", "wontfix"].includes(status),
      ),
    agent: ready.filter(({ status }) => status === "ready-for-agent"),
    human: ready.filter(({ status }) => status === "ready-for-human"),
    decisions: ready.filter(({ status }) => status === "unclaimed"),
  };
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
      const folder = join(root, feature);
      const entries = readdirSync(folder);
      const directory = join(folder, "issues");
      if (!requested.length && !entries.includes("issues")) continue;
      const files = readdirSync(directory)
        .filter((name) => name.endsWith(".md"))
        .sort();
      if (!files.length) throw new Error("No tickets found");
      const ready = frontier(
        files.map((file) => [
          file,
          readFileSync(join(directory, file), "utf8"),
        ]),
        entries.includes("deferred")
          ? readdirSync(join(folder, "deferred"))
          : [],
      );
      console.log(
        `${feature}: ${ready.complete ? "complete" : "open"} (${files.length} tickets)`,
      );
      if (ready.complete) continue;
      for (const { title, blocker } of ready.gates)
        console.log(`  Qualification pending for ${title}: ${blocker}`);
      for (const [label, queue] of [
        ["Agent", ready.agent],
        ["Human", ready.human],
        ["Wayfinder", ready.decisions],
      ]) {
        if (!queue.length) continue;
        console.log(`  ${label}: ${queue.length} unblocked by dependencies`);
        for (const ticket of queue)
          console.log(
            `    ${ticket.title}${ticket.requires ? ` (requires: ${ticket.requires})` : ""}`,
          );
      }
      if (!ready.agent.length && !ready.human.length && !ready.decisions.length)
        console.log(
          "  No available tickets. Check claims, triage and blockers.",
        );
    } catch (error) {
      console.error(`${feature}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
