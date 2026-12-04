import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.js";

export async function migrateDatabase(connectionString: string) {
  const { db, pool } = createDatabase(connectionString);
  try {
    await migrate(db, {
      migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
    });
  } finally {
    await pool.end();
  }
}
