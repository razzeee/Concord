import {
  repositoryFullNameSchema,
  type CommitStatus,
} from "@concord/contracts";
import {
  createGitForgeProvider,
  GitForgeRequestError,
  parseGitForgeType,
} from "@concord/git";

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
