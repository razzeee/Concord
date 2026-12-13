import type { PrGuide } from "@concord/contracts";
import {
  codeReviewFindings as findings,
  codeReviews as reviews,
  type createDatabase,
} from "@concord/database";
import type { GitForgeProvider, GitForgeOperations } from "@concord/git";
import { and, eq } from "drizzle-orm";

export async function inspectLinkedPull(
  db: ReturnType<typeof createDatabase>["db"],
  workspaceId: string,
  pin: NonNullable<typeof reviews.$inferSelect.repositoryPin>,
  provider: GitForgeProvider,
  repository: string,
  operations: GitForgeOperations,
  item: { number: number; guide?: PrGuide },
  generate: boolean,
) {
  const { number } = item;
  const url = `${operations.pullRequestsUrl}/${number}`;
  const read = async () => {
    const pull = await operations.getPull(number).catch(() => null);
    if (pull?.value.number !== number) return null;
    return {
      title: pull.value.title,
      head: pull.value.head.sha,
      base: pull.diffBaseSha,
      url: pull.value.html_url,
    };
  };
  const pr = await read();
  const result = {
    number,
    url,
    title: pr?.title ?? null,
    guide: item.guide ?? null,
    stale: !!item.guide,
    needsRecheck: [] as { id: string; title: string }[],
  };
  if (!pr)
    return {
      ...result,
      unavailable: "The forge did not return this pull request.",
    };
  const { head, base } = pr;
  result.stale =
    !!item.guide && (item.guide.base !== base || item.guide.head !== head);
  const open = await db
    .select({
      id: findings.id,
      title: findings.title,
      file: findings.filePath,
      head: reviews.headRevision,
      rechecks: findings.rechecks,
    })
    .from(findings)
    .innerJoin(reviews, eq(reviews.id, findings.reviewId))
    .where(
      and(
        eq(findings.workspaceId, workspaceId),
        eq(reviews.workspaceId, workspaceId),
        eq(reviews.repositoryPin, pin),
        eq(reviews.pullRequestNumber, number),
        eq(reviews.pullRequestUrl, pr.url),
        eq(findings.decision, "open"),
      ),
    );
  result.needsRecheck = open
    .filter((f) => f.head !== head && f.rechecks.at(-1)?.headRevision !== head)
    .map(({ id, title }) => ({ id, title }));
  if (!base)
    return {
      ...result,
      unavailable: "The forge has no matching diff for the current head.",
    };
  if (!generate) return { ...result, unavailable: null };
  const files = await provider
    .getPullRequestFiles(repository, number, { limit: 100 })
    .catch(() => null);
  if (!files?.length)
    return {
      ...result,
      unavailable: "The forge did not return changed files.",
    };
  const current = await read();
  if (current?.base !== base || current.head !== head || current.url !== pr.url)
    return {
      ...result,
      stale: !!item.guide,
      needsRecheck: [],
      unavailable: "Could not confirm the same revisions. Refresh the guide.",
    };
  const flagged = new Set(open.map((f) => f.file));
  const ranked = files
    .map((file) => {
      const changes = file.additions + file.deletions;
      const concern =
        flagged.has(file.path) ||
        (!!file.previousPath && flagged.has(file.previousPath));
      const sensitive =
        /(?:^|[/. _-])(?:auth|permissions?|policy|secrets?|migrations?|security|credentials?)(?:[/. _-]|$)/i.test(
          file.path,
        );
      return {
        path: file.path,
        changes,
        priority: concern ? 2 : sensitive ? 1 : 0,
        reason: concern
          ? "Open finding"
          : sensitive
            ? "Check access or data changes"
            : file.status,
      };
    })
    .sort((a, b) => b.priority - a.priority || b.changes - a.changes);
  const guide = {
    base,
    head,
    partial: files.length > 10,
    files: ranked
      .slice(0, 10)
      .map(({ path, changes, reason }) => ({ path, changes, reason })),
  };
  return { ...result, guide, stale: false, unavailable: null };
}
