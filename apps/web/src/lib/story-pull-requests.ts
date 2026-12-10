import { omitUndefined } from "@concord/contracts";
import { useQueries } from "@tanstack/react-query";
import { getGetApiWorkspacesWorkspaceIdPullRequestsQueryOptions } from "@/api/generated/concord";
import type {
  DeliveryPullRequests,
  WorkbenchThreadSummary,
} from "@concord/contracts";
import type { GetApiWorkspacesWorkspaceIdPullRequests200PullRequestsItem } from "@/api/generated/models";

export function batchStoryPaths(stories: readonly { path: string }[]) {
  const maxEncodedStoryPathBytes = 4096;
  const batches: string[][] = [];
  let batch: string[] = [];
  let length = 0;
  for (const { path } of stories) {
    const size = new URLSearchParams({ storyPath: path }).toString().length + 1;
    if (batch.length && length + size > maxEncodedStoryPathBytes) {
      batches.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(path);
    length += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function matchesStoryPullRequest(
  pr: GetApiWorkspacesWorkspaceIdPullRequests200PullRequestsItem,
  story: { path: string },
  options: {
    revision?: string | undefined;
    historical?: boolean | undefined;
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
  return Boolean(
    pr.workbenchThreadId && options.threadIds?.includes(pr.workbenchThreadId),
  );
}

export function deliveryPullRequestSearch(
  pr: Pick<DeliveryPullRequests["pullRequests"][number], "number" | "url"> &
    Pick<DeliveryPullRequests, "connectionId" | "sourceGeneration">,
) {
  return omitUndefined({
    pr: pr.number,
    prUrl: pr.url,
    connectionId: pr.connectionId,
    sourceGeneration: pr.sourceGeneration,
  });
}

export function useStoryPullRequests(
  workspaceId: string,
  stories: {
    path: string;
    threads: Pick<
      WorkbenchThreadSummary,
      | "applicationConnectionId"
      | "applicationSourceGeneration"
      | "pullRequestUrl"
      | "pullRequestNumber"
      | "storyRevision"
      | "storyMatchesCurrent"
    >[];
  }[],
  revision?: string,
  delivery = false,
  historical = false,
) {
  type Source = Pick<DeliveryPullRequests, "connectionId" | "sourceGeneration">;
  type StoryPr = GetApiWorkspacesWorkspaceIdPullRequests200PullRequestsItem &
    Source &
    Pick<DeliveryPullRequests, "provider" | "delivery">;
  const threadsByPath = new Map(
    stories.map((story) => [story.path, story.threads]),
  );
  const groups = new Map<string, { source: Source; paths: Set<string> }>();
  function include(path: string, source: Source) {
    const key = `${source.connectionId}:${source.sourceGeneration}`;
    const group = groups.get(key) ?? { source, paths: new Set<string>() };
    group.paths.add(path);
    groups.set(key, group);
  }
  for (const story of stories) {
    for (const thread of story.threads) {
      if (
        thread.applicationConnectionId &&
        thread.pullRequestNumber &&
        (thread.storyRevision === revision ||
          (!historical && thread.storyMatchesCurrent))
      )
        include(story.path, {
          connectionId: thread.applicationConnectionId,
          sourceGeneration: thread.applicationSourceGeneration ?? 1,
        });
    }
    include(story.path, {});
  }
  const batches = [...groups.values()].flatMap(({ paths, source }) =>
    batchStoryPaths([...paths].map((path) => ({ path }))).map((storyPath) => ({
      storyPath,
      ...source,
    })),
  );
  const queries = useQueries({
    queries: batches.map((batch) =>
      getGetApiWorkspacesWorkspaceIdPullRequestsQueryOptions(
        workspaceId,
        omitUndefined({
          ...batch,
          storyRevision: revision,
          delivery: delivery ? "true" : undefined,
          historical: historical ? "true" : undefined,
        }),
        { query: { retry: false, refetchInterval: delivery ? 30000 : false } },
      ),
    ),
  });
  const byPath = new Map<
    string,
    {
      pullRequests: StoryPr[];
      hasUnavailableSource: boolean;
      hasAvailableSource: boolean;
    }
  >();
  batches.forEach((batch, index) => {
    const query = queries[index]!;
    const data = query.isError ? undefined : query.data;
    const sourceUnavailable =
      query.isError ||
      !!data?.delivery?.unavailable ||
      (!!batch.connectionId && data?.repositoryFullName === null);
    for (const path of batch.storyPath) {
      const list = byPath.get(path) ?? {
        pullRequests: [],
        hasUnavailableSource: false,
        hasAvailableSource: false,
      };
      list.hasUnavailableSource ||= sourceUnavailable;
      list.hasAvailableSource ||=
        !!data?.repositoryFullName && !data.delivery?.unavailable;
      for (const pr of data?.pullRequests ?? []) {
        const matching = threadsByPath
          .get(path)
          ?.filter(
            (thread) =>
              thread.applicationConnectionId &&
              thread.pullRequestUrl === pr.url,
          );
        if (
          matching?.length &&
          !matching.some(
            (thread) =>
              thread.applicationConnectionId === data?.connectionId &&
              (thread.applicationSourceGeneration ?? 1) ===
                data?.sourceGeneration &&
              (thread.storyRevision === revision ||
                (!historical && thread.storyMatchesCurrent)),
          )
        )
          continue;
        if (!list.pullRequests.some((existing) => existing.url === pr.url))
          list.pullRequests.push({
            ...pr,
            connectionId: data?.connectionId,
            sourceGeneration: data?.sourceGeneration,
            provider: data?.provider,
            delivery: data?.delivery,
          });
      }
      byPath.set(path, list);
    }
  });
  return byPath;
}
