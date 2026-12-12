import assert from "node:assert/strict";
import test from "node:test";
import { frontier } from "./check-tickets.mjs";

function ticket(id, dependencies = "None", status = "ready-for-agent") {
  return [
    `${id}-work.md`,
    `# ${id}: Work\n**Blocked by:** ${dependencies}\n**Status:** ${status}`,
  ];
}

test("only agent tickets with every blocker done are candidates", () => {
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
  assert.deepEqual(
    frontier(files).map(({ title, requires }) => [title, requires]),
    [["03: Work", "Staging access"]],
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
