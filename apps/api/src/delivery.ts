import {
  repositoryFullNameSchema,
  type CommitStatus,
  type storyDeliverySchema,
} from "@werkli/contracts";
import {
  createGitForgeProvider,
  GitForgeRequestError,
  parseGitForgeType,
  type GitForgePullRequestEvent,
} from "@werkli/git";

export function reviewTransition({
  action,
  status,
  previous,
  at,
  manual,
  readinessChanged,
  verified = false,
}: {
  action: GitForgePullRequestEvent["action"];
  status: ReturnType<typeof storyDeliverySchema.parse>["status"];
  previous: string | null;
  at: number;
  manual: number | null;
  readinessChanged: boolean;
  verified?: boolean;
}) {
  if (manual !== null && at < manual) return "ignore";
  if (!Number.isFinite(at) || at === manual) return "verify";
  if (action === "opened") return previous === null ? "apply" : "ignore";
  if (action === "reopened") return "apply";
  if (status === "done") return "ignore";
  if (action === "closed") return previous === "closed" ? "ignore" : "apply";
  if (previous === "closed") return verified ? "apply" : "verify";
  if (!previous && manual !== null) return verified ? "ignore" : "verify";
  return readinessChanged ? "apply" : "ignore";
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
