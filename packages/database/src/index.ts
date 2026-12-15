import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}

export function draftSourceMatches(
  draft: Pick<
    typeof schema.contextDrafts.$inferSelect,
    "connectionId" | "baseGeneration" | "baseSourceGeneration"
  >,
  connection: Pick<
    typeof schema.repositoryConnections.$inferSelect,
    "id" | "generation" | "sourceGeneration"
  >,
) {
  return (
    draft.connectionId === connection.id &&
    (draft.baseSourceGeneration === null
      ? draft.baseGeneration === connection.generation
      : draft.baseSourceGeneration === connection.sourceGeneration)
  );
}

export * from "./schema.js";
export * from "./gap-sources.js";
export * from "./ai-usage.js";
export * from "./repository-reindex.js";
export * from "./skill-adoptions.js";
export * from "./schedule-outcome.js";
export * from "./migrate-database.js";
