import {
  backfillWorkspaceOwners,
  createDatabase,
  migrateDatabase,
} from "./index.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
await migrateDatabase(databaseUrl);
const { db, pool } = createDatabase(databaseUrl);
try {
  await backfillWorkspaceOwners(db);
} finally {
  await pool.end();
}
