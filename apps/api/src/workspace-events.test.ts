import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, test, vi } from "vitest";
import { streamWorkspaceEvents } from "./workspace-events.js";

test("disconnect during replay leaves no workspace poll or heartbeat", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    const read = vi.fn(async () => true);
    const stream = streamWorkspaceEvents(response, read, vi.fn());
    expect(read).toHaveBeenCalledOnce();
    response.destroy();
    response.emit("close");
    await stream;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
