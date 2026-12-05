import { locks } from "node:worker_threads";

function threadLockName(threadId: string) {
  return `workbench:${threadId.toLowerCase()}`;
}

export function withThreadMutation<T>(
  threadId: string,
  operation: () => Promise<T>,
) {
  return locks.request(threadLockName(threadId), operation);
}

export function tryThreadMaintenance(
  threadId: string,
  operation: () => Promise<number>,
) {
  return locks.request(
    threadLockName(threadId),
    { ifAvailable: true },
    (lock) => (lock ? operation() : 0),
  );
}
