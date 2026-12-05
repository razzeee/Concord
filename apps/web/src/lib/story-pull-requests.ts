import type { GetApiWorkspacesWorkspaceIdPullRequests200PullRequestsItem } from "@/api/generated/models";

export function matchesStoryPullRequest(
  pr: GetApiWorkspacesWorkspaceIdPullRequests200PullRequestsItem,
  story: { id?: string | null; path: string },
  options: {
    revision?: string;
    historical?: boolean;
    threadIds?: readonly string[];
  } = {},
) {
  if (options.historical)
    return Boolean(
      options.revision &&
      pr.storyRevision === options.revision &&
      pr.storyPath === story.path,
    );
  if (
    options.revision &&
    pr.storyRevision &&
    pr.storyRevision !== options.revision &&
    !pr.storyMatchesCurrent
  )
    return false;
  if (pr.storyPath) return pr.storyPath === story.path;
  if (pr.workbenchThreadId && options.threadIds?.includes(pr.workbenchThreadId))
    return true;
  return (
    pr.body.includes(story.path) ||
    Boolean(
      story.id &&
      pr.headRef.toLowerCase().includes(story.id.slice(0, 16).toLowerCase()),
    )
  );
}
