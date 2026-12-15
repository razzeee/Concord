import { verifyRepositoryAccess } from "@concord/auth";
import { deliverySources, type createDatabase } from "@concord/database";

type Source = { repositoryId: string; generation: number };

export async function deliveryGapAccess(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select" | "execute">,
  userId: string,
  workspaceId: string,
  allowed: boolean,
  sources: Source[],
) {
  const ids = new Set(sources.map((source) => source.repositoryId));
  const readable = new Map<string, number>();
  if (allowed && ids.size) {
    const repositories = await deliverySources(db, workspaceId, [...ids]);
    for (const { id, url, generation } of repositories)
      if (
        url &&
        (await verifyRepositoryAccess(db, userId, workspaceId, {
          readUrl: url,
        }))
      )
        readable.set(id, generation);
  }
  return (records?: Source[]) =>
    !records ||
    records.every(
      (record) => readable.get(record.repositoryId) === record.generation,
    );
}
