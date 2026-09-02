import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.js";

const { db, pool } = createDatabase();
await migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
await pool.end();
