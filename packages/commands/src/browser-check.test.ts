import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  draftPreviewAction,
  draftPreviewExpectation,
} from "@concord/contracts";
import { collectBrowserCheck } from "./browser-check.js";

const check = {
  id: randomUUID(),
  workspaceId: randomUUID(),
  proposal: {
    application: {
      connectionId: randomUUID(),
      generation: 1,
      revision: "a".repeat(40),
    },
    storyRevision: "b".repeat(40),
    criterion: { offset: 0, text: "Submit a draft." },
    action: draftPreviewAction,
    expected: draftPreviewExpectation,
    width: 390,
    height: 844,
  },
};
const record = {
  id: check.id,
  revision: check.proposal.application.revision,
  viewport: { width: 390, height: 844 },
  outcome: "Failed",
  observation: "The list is empty after reload.",
  screenshot: null,
};

test.each([
  [record, false, "Failed"],
  [{ ...record, listState: "empty", submissionStatus: 422 }, false, "Failed"],
  [
    {
      ...record,
      listState: "listed",
      submissionStatus: 422,
      outcome: "Passed",
    },
    false,
    "Blocked",
  ],
  [record, true, "Blocked"],
  [{ ...record, outcome: "Passed" }, false, "Blocked"],
  [
    { ...record, observation: "The contributor fixture is missing." },
    false,
    "Blocked",
  ],
  [{ ...record, id: randomUUID() }, false, "Blocked"],
  [{ ...record, revision: "c".repeat(40) }, false, "Blocked"],
  [{ ...record, viewport: { width: 844, height: 390 } }, false, "Blocked"],
  [{ ...record, screenshot: "broken" }, true, "Blocked"],
  [
    { ...record, screenshot: "iVBORw0KGgoAAAANSUhEUgAAAYYAAANMAQAAAABwFzez" },
    true,
    "Blocked",
  ],
  [
    {
      ...record,
      outcome: "Blocked",
      observation: "The contributor fixture is missing.",
    },
    true,
    "Blocked",
  ],
] as const)(
  "validates the runner observation and capture requirement %#",
  async (observed, required, outcome) => {
    const store = {
      bucket: "local",
      get: vi.fn().mockResolvedValue(Buffer.from(JSON.stringify(observed))),
      put: vi.fn(),
      close: vi.fn(),
    };
    const receipt = {
      state: "completed",
      exitCode: 0,
      cleanup: "completed",
      reason: "process_exited",
      stdout: {
        head: "",
        tail: "",
        omittedBytes: 0,
        artifact: {
          bucket: "local",
          key: "stdout",
          bytes: 1,
          checksum: "d".repeat(64),
          mediaType: "application/octet-stream",
        },
      },
    } as const;
    const result = await collectBrowserCheck(check, receipt, required, store);
    expect(result).toMatchObject({ outcome, screenshot: null });
    if ("submissionStatus" in observed && outcome === "Failed")
      expect(result.observation).toBe(
        "The preview returned HTTP 422 for the submission. The list is empty after reload.",
      );
    if (observed.outcome === "Blocked")
      expect(result.observation).toBe(observed.observation);
    expect(store.put).not.toHaveBeenCalled();
  },
);
