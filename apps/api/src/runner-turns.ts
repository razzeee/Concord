import { runnerTurnSchema, type runnerPulseSchema } from "@concord/contracts";
import type { z } from "zod";

type Turn = z.infer<typeof runnerTurnSchema>;
type Pending = {
  turn: Turn;
  connectionId: string;
  claimed: boolean;
  authorize: () => Promise<boolean>;
  finish: (text: string | null) => void;
};
const pending = new Map<string, Pending>();

export async function dispatchRunnerTurn(
  runnerId: string,
  connectionId: string,
  input: Omit<Turn, "id">,
  signal: AbortSignal,
  authorize: Pending["authorize"],
) {
  const turn = runnerTurnSchema.parse({ ...input, id: crypto.randomUUID() });
  if (pending.has(runnerId) || signal.aborted)
    throw new Error("Personal runner unavailable");
  return new Promise<string>((resolve, reject) => {
    const abort = () => finish(null);
    function finish(text: string | null) {
      if (pending.get(runnerId)?.turn !== turn) return;
      pending.delete(runnerId);
      signal.removeEventListener("abort", abort);
      if (text) resolve(text);
      else reject(new Error("Personal runner unavailable"));
    }
    pending.set(runnerId, {
      turn,
      connectionId,
      claimed: false,
      authorize,
      finish,
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function exchangeRunnerTurn(
  id: string,
  connectionId: string,
  model: string | undefined,
  result: z.infer<typeof runnerPulseSchema>["result"],
) {
  const entry = pending.get(id);
  if (!entry) return;
  if (entry.connectionId !== connectionId || entry.turn.model !== model) {
    entry.finish(null);
    return;
  }
  if (entry.claimed && result?.id !== entry.turn.id) return;
  if (!(await entry.authorize().catch(() => false))) {
    entry.finish(null);
    return;
  }
  if (pending.get(id) !== entry) return;
  if (!entry.claimed) {
    entry.claimed = true;
    return entry.turn;
  }
  if (result?.id === entry.turn.id) entry.finish(result.text);
  return;
}
