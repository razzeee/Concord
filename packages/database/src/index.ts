import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}

export * from "./schema.js";
export * from "./ai-usage.js";
export * from "./repository-reindex.js";
export * from "./skill-adoptions.js";
export * from "./schedule-outcome.js";
export * from "./migrate-database.js";
