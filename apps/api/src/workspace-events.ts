import type { ServerResponse } from "node:http";

export async function streamWorkspaceEvents(
  response: ServerResponse,
  writeEvents: () => Promise<boolean>,
  reportError: (error: unknown) => void,
) {
  let interval: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  const stop = () => {
    clearInterval(interval);
    clearInterval(heartbeat);
    if (!response.destroyed && !response.writableEnded) response.end();
  };
  response.once("close", stop);
  if (response.destroyed || response.writableEnded) return;
  try {
    if (!(await writeEvents())) return stop();
  } catch (error) {
    stop();
    throw error;
  }
  if (response.destroyed || response.writableEnded) return;
  let writing = false;
  interval = setInterval(() => {
    if (writing) return;
    writing = true;
    void writeEvents()
      .then((allowed) => {
        if (!allowed) stop();
      })
      .catch(reportError)
      .finally(() => {
        writing = false;
      });
  }, 1000);
  heartbeat = setInterval(() => response.write(": keepalive\n\n"), 15_000);
}
