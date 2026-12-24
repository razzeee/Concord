import {
  repositoryFullNameSchema,
  type CommitStatus,
  type storyDeliverySchema,
} from "@werkli/contracts";
import {
  createGitForgeProvider,
  GitForgeRequestError,
  parseGitForgeType,
  requestTimestamp,
  type GitForgePullRequestEvent,
} from "@werkli/git";

const reviewActions = [
  "closed",
  "reopened",
  "opened",
  "ready",
  "draft",
] as const;

export function pendingReviewActions(
  pending: Record<string, unknown>,
  action: string,
  timestamp: string,
) {
  const prior = pending.signedAction;
  if (prior === "synchronized") return;
  if (action === "synchronized") return "keep";
  const previous = requestTimestamp(
    pending.signedTimestamp ?? pending.sourceTimestamp,
  );
  const incoming = requestTimestamp(timestamp);
  if (previous > incoming) return "keep";
  if (!incoming || previous !== incoming) return;
  const tied = reviewActions.filter(
    (value) =>
      value === prior ||
      value === action ||
      (Array.isArray(pending.tiedActions) &&
        pending.tiedActions.includes(value)),
  );
  return tied.length > 1 ? tied : undefined;
}

export function reviewTransition({
  action,
  status,
  previous,
  at,
  manual,
  reviewChanged,
  signedReadiness = false,
  verified = false,
}: {
  action: GitForgePullRequestEvent["action"];
  status: ReturnType<typeof storyDeliverySchema.parse>["status"];
  previous: string | null;
  at: number;
  manual: number | null;
  reviewChanged: boolean;
  signedReadiness?: boolean;
  verified?: boolean;
}) {
  if (manual !== null && at < manual) return "ignore";
  if (!Number.isFinite(at) || at === manual) {
    if (!verified) return "verify";
    if (manual !== null || status === "done") return "ignore";
    return action === "closed" || signedReadiness ? "apply" : "ignore";
  }
  if (action === "opened") return previous === null ? "apply" : "ignore";
  if (action === "reopened") return "apply";
  if (status === "done") return "ignore";
  if (action === "closed") return reviewChanged ? "apply" : "ignore";
  if (previous === "closed") return verified ? "apply" : "verify";
  if (!previous && manual !== null) {
    if (!verified) return "verify";
    return signedReadiness ? "apply" : "ignore";
  }
  return reviewChanged ? "apply" : "ignore";
}

export class DeliveryError extends Error {
  constructor(
    public statusCode: number,
    public errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

export function forgeDelivery(
  providerType: string,
  base: string,
  fullName: string,
  token: string,
) {
  if (!repositoryFullNameSchema.safeParse(fullName).success) {
    throw new DeliveryError(
      502,
      "git_forge_unavailable",
      "Invalid repository full name",
    );
  }
  const provider = createGitForgeProvider(
    parseGitForgeType(providerType),
    base,
    token,
  );
  return {
    listPullRequests: (options?: {
      state?: "open" | "closed" | "all";
      limit?: number;
      page?: number;
    }) => provider.listPullRequests(fullName, options),
    getPullRequest: (prNumber: number) =>
      provider.getPullRequest(fullName, prNumber),
    async pullRequestDiff(prNumber: number) {
      try {
        return await provider.getPullRequestDiff(fullName, prNumber);
      } catch (error) {
        if (error instanceof DeliveryError) throw error;
        if (error instanceof GitForgeRequestError && error.status === 404) {
          throw new DeliveryError(
            404,
            "pull_request_not_found",
            `Pull request #${prNumber} was not found.`,
          );
        }
        throw new DeliveryError(
          502,
          "git_forge_unavailable",
          "Could not load pull request diff from the Git forge.",
        );
      }
    },
    commitStatus(sha: string | null): Promise<CommitStatus> {
      return provider.getCommitStatus(fullName, sha);
    },
  };
}

export function forgejoDelivery(base: string, fullName: string, token: string) {
  return forgeDelivery("forgejo", base, fullName, token);
}
