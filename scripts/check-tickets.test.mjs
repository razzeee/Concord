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
  const files = [
    ticket("01", "None", "completed"),
    ticket("02", "01", "resolved"),
    pending,
    ticket("04", "02, 03"),
    ticket("05", "None", "ready-for-human"),
    ticket("06", "[Issue #05](05-work.md)"),
    ticket("07", "None", "claimed"),
  ];
  const ready = frontier(files);
  assert.deepEqual(
    ready.agent.map(({ title, requires }) => [title, requires]),
    [["03: Work", "Staging access"]],
  );
  assert.deepEqual(
    ready.human.map(({ title }) => title),
    ["05: Work"],
  );
});

test("human decisions and claimed work keep a graph open", () => {
  for (const status of ["ready-for-human", "claimed", "needs-info"]) {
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

test("ruling out a Wayfinder question closes it without answering it", () => {
  const excluded = [
    "01-transfer.md",
    "# 01: Transfer?\nType: grilling\nStatus: wontfix",
  ];
  const dependent = [
    "02-recovery.md",
    "# 02: Recovery?\nType: research\nStatus: unclaimed\nBlocked by: 01",
  ];
  assert.equal(frontier([excluded]).complete, true);
  const pending = frontier([excluded, dependent]);
  assert.equal(pending.complete, false);
  assert.deepEqual(pending.decisions, []);
});

test("duplicate metadata cannot override an earlier value", () => {
  for (const field of [
    "Status",
    "Type",
    "Blocked by",
    "External prerequisites",
  ]) {
    const file = ticket("01");
    if (!file[1].includes(`${field}:`)) file[1] += `\n${field}: research`;
    file[1] += `\n**${field}:** resolved`;
    assert.throws(() => frontier([file]), /duplicate/);
  }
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
