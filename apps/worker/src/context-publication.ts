import { contextDrafts, enqueueRepositoryReindex } from "@concord/database";
import { eq } from "drizzle-orm";

export async function recordPublishedContextDraft(
  tx: Parameters<typeof enqueueRepositoryReindex>[0],
  repository: Parameters<typeof enqueueRepositoryReindex>[1],
  publication: {
    draftId: string;
    branch: string;
    revision: string;
    markdown: string;
    publishedAt: Date;
  },
) {
  await tx
    .update(contextDrafts)
    .set({
      status: "published",
      branch: publication.branch,
      publishedRevision: publication.revision,
      publishedMarkdown: publication.markdown,
      updatedAt: publication.publishedAt,
    })
    .where(eq(contextDrafts.id, publication.draftId));
  await enqueueRepositoryReindex(tx, repository, publication.revision);
}
