import assert from "node:assert/strict";
import test from "node:test";
import { frontier } from "./check-tickets.mjs";

function ticket(id, dependencies = "None", status = "ready-for-agent") {
  return [
    `${id}-work.md`,
    `# ${id}: Work\n**Blocked by:** ${dependencies}\n**Status:** ${status}`,
  ];
}

test("separates unblocked agent and human work with prerequisites", () => {
  const pending = ticket("03", "01: First; 02: Second");
  pending[1] +=
    "\n**External prerequisites:** Staging access\n## Comments\nStatus: completed";
  const human = ticket("05", "None", "ready-for-human");
  human[1] += "\nExternal prerequisites: Release owner approval";
  const files = [
    ticket("01", "None", "completed"),
    ticket("02", "01", "resolved"),
    pending,
    ticket("04", "02, 03"),
    human,
    ticket("06", "[Issue #05](05-work.md)"),
    ticket("07", "None", "claimed"),
  ];
  const ready = frontier(files);
  assert.equal(ready.complete, false);
  assert.deepEqual(
    ready.agent.map(({ title, requires }) => [title, requires]),
    [["03: Work", "Staging access"]],
  );
  assert.deepEqual(
    ready.human.map(({ title }) => title),
    ["05: Work"],
  );
});

test("claimed work and missing information keep a graph open", () => {
  for (const status of ["claimed", "needs-info"]) {
    assert.equal(frontier([ticket("01", "None", status)]).complete, false);
  }
  assert.equal(frontier([ticket("01", "None", "completed")]).complete, true);
});

test("Wayfinder exposes only unclaimed questions with resolved blockers", () => {
  const ownership = [
    "01-ownership.md",
    "# 01: Who controls a workspace after transfer?\nType: grilling\nStatus: resolved\n\n## Answer\nThe destination accepts the transfer.",
  ];
  const recovery = [
    "02-recovery.md",
    "# 02: How does a transfer recover?\nType: research\nStatus: unclaimed\nBlocked by: 01\n\n## Question\nWhat happens after an interruption?",
  ];
  const ready = frontier([ownership, recovery]);
  assert.deepEqual(
    ready.decisions.map(({ title }) => title),
    ["02: How does a transfer recover?"],
  );
  ownership[1] = ownership[1].replace("resolved", "claimed");
  assert.deepEqual(frontier([ownership, recovery]).decisions, []);
});

test("duplicate metadata cannot override an earlier value", () => {
  for (const field of [
    "Status",
    "Type",
    "Classification",
    "Blocked by",
    "Qualification blocked by",
    "External prerequisites",
  ]) {
    const file = ticket("01");
    if (!file[1].includes(`${field}:`)) file[1] += `\n${field}: research`;
    file[1] += `\n**${field}:** resolved`;
    assert.throws(() => frontier([file]), /duplicate/);
  }
});

test("qualification can depend on downstream implementation without blocking it", () => {
  const commands = ticket("27", "None", "completed");
  commands[1] += "\nQualification blocked by: 33: Live test";
  const schedule = ticket("29", "27");
  const ready = frontier([commands, schedule, ticket("33", "29")]);
  assert.deepEqual(
    ready.agent.map((t) => t.title),
    ["29: Work"],
  );
  assert.deepEqual(ready.gates, [{ title: "27: Work", blocker: "33: Work" }]);
  assert.equal(ready.complete, false);
  assert.deepEqual(
    frontier([commands, schedule, ticket("33", "29", "completed")]).gates,
    [],
  );
});

test("qualification rejects cycles and missing gates", () => {
  const one = ticket("01");
  one[1] += "\nQualification blocked by: 02";
  const two = ticket("02");
  two[1] += "\nQualification blocked by: 01";
  assert.throws(() => frontier([one, two]), /Qualification cycle/);
  assert.throws(() => frontier([one]), /missing blocker 2/);
  assert.throws(() => frontier([one], ["02-later.md"]), /deferred blocker/);
});

test("status and classification require prerequisites independently of links", () => {
  assert.throws(
    () => frontier([ticket("01", "None", "ready-for-human")]),
    /External prerequisites/,
  );
  for (const classification of ["live-qualification", "human-decision"]) {
    const work = ticket("02");
    work[1] += `\n**Classification:** ${classification}`;
    assert.throws(() => frontier([work]), /External prerequisites/);
    work[1] += "\nExternal prerequisites: Operator access";
    assert.equal(frontier([work]).agent[0].requires, "Operator access");
  }
  const local = ticket("03");
  local[1] +=
    "\nClassification: local-acceptance\nSee [Live qualification](../spec.md#live-checks)";
  assert.equal(frontier([local]).agent.length, 1);
  local[1] = local[1].replace("local-acceptance", "live-qualificaton");
  assert.throws(() => frontier([local]), /invalid classification/);
});

test("active work cannot depend on deferred proposals", () => {
  assert.throws(
    () => frontier([ticket("01", "84: Transfer")], ["84-transfer.md"]),
    /deferred blocker 84/,
  );
});

test("broken graphs fail even outside the ready queue", () => {
  assert.throws(() => frontier([ticket("01"), ticket("01")]), /duplicate/);
  assert.throws(() => frontier([ticket("01", "02")]), /missing blocker 2/);
  assert.throws(
    () => frontier([ticket("01", "None", "done")]),
    /invalid status/,
  );
  assert.throws(() => frontier([ticket("01", "approval")]), /Invalid blocker/);
  assert.throws(
    () =>
      frontier([
        ticket("01", "02"),
        ticket("02", "03"),
        ticket("03", "01", "completed"),
      ]),
    /cycle: 1 -> 2 -> 3 -> 1/,
  );
});
