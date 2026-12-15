import { and, sql } from "drizzle-orm";
import {
  contextChangeSubmissions,
  contextDrafts,
  documentSuggestions,
  sessionEvents,
} from "@concord/database";

export const reviewedSuggestionDraft = and(
  sql`${documentSuggestions.acceptedChange}->>'requestId' = ${contextDrafts.id}::text`,
  sql`exists (
    select 1 from ${contextChangeSubmissions}
    where ${contextChangeSubmissions.requestId} = ${contextDrafts.id}
      and ${contextChangeSubmissions.draftId} = ${contextDrafts.id}
      and ${contextChangeSubmissions.draftSnapshot}->>'connection_id' = ${contextDrafts.connectionId}::text
      and ${contextChangeSubmissions.draftSnapshot}->>'base_revision' = ${contextDrafts.baseRevision}
      and ${contextChangeSubmissions.draftSnapshot}->>'base_source_generation' is not distinct from ${contextDrafts.baseSourceGeneration}::text
      and ${contextChangeSubmissions.draftSnapshot}->>'path' = ${contextDrafts.path}
      and ${contextChangeSubmissions.draftSnapshot}->>'rendered_markdown' = ${contextDrafts.renderedMarkdown}
      and (${contextDrafts.publishedMarkdown} is null or ${contextDrafts.publishedMarkdown} = ${contextDrafts.renderedMarkdown})
  )`,
);

export const suggestionRetryRequestId = sql<string | null>`(
  select ${sessionEvents.payload}->>'retryRequestId'
  from ${sessionEvents}
  where ${sessionEvents.operationKey} = 'context-draft-publish:' || ${contextDrafts.publicationOperationId}::text
    and ${contextDrafts.status} in ('draft', 'stale')
)`;
