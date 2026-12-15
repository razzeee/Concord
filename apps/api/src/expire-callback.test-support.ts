import { type createDatabase } from "@concord/database";
import { sql, type SQL } from "drizzle-orm";
import { expect, vi } from "vitest";

export async function expireDuringWrite<T>(
  db: ReturnType<typeof createDatabase>["db"],
  table: SQL,
  callback: () => Promise<T>,
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const pending = await db.transaction(async (tx) => {
      await tx.execute(sql`lock table ${table} in share mode`);
      const { rows } = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      const response = callback();
      await vi.waitFor(async () => {
        const blocked = await db.execute(sql`
          select 1 from pg_stat_activity
          where ${rows[0]!.pid} = any(pg_blocking_pids(pid))`);
        expect(blocked.rowCount).toBe(1);
      });
      vi.setSystemTime(Date.now() + 600_000);
      return { response };
    });
    return await pending.response;
  } finally {
    vi.useRealTimers();
  }
}
