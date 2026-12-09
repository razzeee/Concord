import { expect, it } from "vitest";
import {
  CommandSourceDeadline,
  CommandSourceError,
} from "./command-source-deadline.js";

it("stops waiting for an uncooperative read when its parent aborts", async () => {
  const parent = new AbortController();
  const deadline = new CommandSourceDeadline(60_000, parent.signal);
  const reason = new Error("caller cancelled verification");
  let observedReason: unknown;
  const verification = deadline.verify((signal) => {
    queueMicrotask(() => {
      parent.abort(reason);
      observedReason = signal.reason;
    });
    return new Promise<void>(() => {});
  });
  await expect(verification).rejects.toMatchObject({
    reason: "source_deadline_exceeded",
    retryable: true,
  });
  expect(observedReason).toBe(reason);
});

it("preserves an already rejected denial when the parent aborts in the next microtask", async () => {
  const parent = new AbortController();
  const deadline = new CommandSourceDeadline(60_000, parent.signal);
  const denied = new CommandSourceError("source_verification_denied");
  const verification = deadline.verify(() => {
    queueMicrotask(() => parent.abort());
    return Promise.reject(denied);
  });
  await expect(verification).rejects.toBe(denied);
});

it("stops waiting when the verification times out before its parent", async () => {
  const deadline = new CommandSourceDeadline(60_000);
  let readSignal: AbortSignal | undefined;
  const verification = deadline.verify((signal) => {
    readSignal = signal;
    return new Promise<void>(() => {});
  }, 20);
  await expect(verification).rejects.toMatchObject({
    reason: "source_transport_unavailable",
    retryable: true,
  });
  expect(readSignal?.aborted).toBe(true);
});

it("preserves verification failures at the Promise boundary", async () => {
  const deadline = new CommandSourceDeadline(60_000);
  const denied = new CommandSourceError("source_verification_denied");
  await expect(deadline.verify(() => Promise.reject(denied))).rejects.toBe(
    denied,
  );
  await expect(
    deadline.verify(() => Promise.reject(new Error())),
  ).rejects.toMatchObject({
    reason: "source_transport_unavailable",
    retryable: true,
  });
  await expect(deadline.verify(async () => "verified")).resolves.toBe(
    "verified",
  );
});
