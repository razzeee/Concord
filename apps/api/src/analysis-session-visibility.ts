import { analysisSessions, storyBrowserChecks } from "@concord/database";
import { sql } from "drizzle-orm";

export const outsideStoryCheckHistory = sql`not exists (select 1 from ${storyBrowserChecks} where ${storyBrowserChecks.id} = ${analysisSessions.id})`;
