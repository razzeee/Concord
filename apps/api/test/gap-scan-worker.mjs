import { withRepositoryVerification } from "@concord/auth";
import { createDatabase, jobOutbox } from "@concord/database";
import { eq } from "drizzle-orm";
import { processGapScan } from "../../worker/src/gap-scans.ts";

process.on("message", async ({ id, repositories }) => {
  const { db, pool } = createDatabase(process.env.TEST_DATABASE_URL);
  try {
    if (repositories) {
      const [job] = await db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.id, id));
      const encryptionKey = Buffer.alloc(32, 7).toString("base64");
      await withRepositoryVerification(
        {
          encryptionKey,
          provider: () => ({ listRepositories: async () => repositories }),
        },
        () => processGapScan(db, job.payload, encryptionKey),
      );
    } else {
      await processGapScan(db, { scanId: id });
    }
  } finally {
    await pool.end();
  }
  process.send(id);
});
