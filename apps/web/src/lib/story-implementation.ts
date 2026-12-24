import type {
  ArtifactCollection,
  WorkbenchThreadSummary,
} from "@werkli/contracts";
import { matchesStoryPullRequest } from "./story-pull-requests";

type Thread = Pick<
  WorkbenchThreadSummary,
  | "id"
  | "number"
  | "status"
  | "storyRevision"
  | "storyMatchesCurrent"
  | "pullRequestUrl"
  | "mergeRevision"
  | "reviewHandoff"
>;
type Request = Parameters<typeof matchesStoryPullRequest>[0];

export function storyImplementation(
  story: Pick<ArtifactCollection["artifacts"][number], "path" | "openPr">,
  revision: string,
  threads: Thread[],
  requests: Request[],
  partial: boolean,
) {
  const current = threads.filter(
    (thread) =>
      !thread.reviewHandoff &&
      (!thread.storyRevision ||
        thread.storyRevision === revision ||
        thread.storyMatchesCurrent),
  );
  const threadIds = current.map((thread) => thread.id);
  const linked = requests.filter((pr) =>
    matchesStoryPullRequest(pr, story, { revision, threadIds }),
  );
  const open = story.openPr ?? linked.find((pr) => pr.state === "open");
  if (open)
    return {
      state: "active",
      label: `Open PR #${open.number}`,
      url: open.url,
    } as const;
  const active = current.find(
    (thread) =>
      thread.status === "active" &&
      !linked.some(
        (pr) => pr.url === thread.pullRequestUrl && pr.state === "merged",
      ),
  );
  if (active)
    return {
      state: "active",
      label: `Workbench thread #${active.number}`,
      thread: active.number,
    } as const;
  const merged = linked.find(
    (pr) =>
      pr.state === "merged" &&
      !pr.unverifiedMergeReceipt &&
      (pr.storyRevision === revision || pr.storyMatchesCurrent),
  );
  const recorded = current.find(
    (thread) =>
      thread.status === "merged" &&
      thread.mergeRevision &&
      thread.storyRevision,
  );
  if (!partial && merged)
    return {
      state: "merged",
      label: `Merged PR #${merged.number}`,
      url: merged.url,
    } as const;
  if (
    !partial &&
    recorded &&
    !linked.some(
      (pr) =>
        pr.url === recorded.pullRequestUrl &&
        (pr.unverifiedMergeReceipt || pr.state !== "merged"),
    )
  )
    return {
      state: "merged",
      label: `Merged in thread #${recorded.number}`,
      thread: recorded.number,
    } as const;
  const uncertain = linked.find((pr) => pr.state === "merged");
  if (uncertain)
    return {
      state: "verify",
      label: `Check merged PR #${uncertain.number}`,
      url: uncertain.url,
    } as const;
  if (recorded)
    return {
      state: "verify",
      label: `Check thread #${recorded.number}`,
      thread: recorded.number,
    } as const;
  return undefined;
}
