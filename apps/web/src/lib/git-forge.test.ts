import { describe, expect, it } from "vitest";
import { forgePullRequestsUrl, openInForgeLabel } from "./git-forge";

describe("forgePullRequestsUrl", () => {
  it("resolves provider-specific pull request list URLs", () => {
    expect(
      forgePullRequestsUrl("http://forgejo:3000/team/app.git/", "forgejo"),
    ).toBe("http://localhost:3000/team/app/pulls");
    expect(forgePullRequestsUrl("https://github.com/org/repo", "github")).toBe(
      "https://github.com/org/repo/pulls",
    );
    expect(
      forgePullRequestsUrl("https://git.internal.test/org/repo", "gitlab"),
    ).toBe("https://git.internal.test/org/repo/-/merge_requests");
  });

  it("infers GitLab from hostname when provider is omitted", () => {
    expect(forgePullRequestsUrl("https://gitlab.com/org/repo")).toBe(
      "https://gitlab.com/org/repo/-/merge_requests",
    );
    expect(
      forgePullRequestsUrl("https://gitlab.company.internal/org/repo"),
    ).toBe("https://gitlab.company.internal/org/repo/-/merge_requests");
  });
});

describe("openInForgeLabel", () => {
  it("formats labels with provider name when known and generic fallback otherwise", () => {
    expect(openInForgeLabel("forgejo")).toBe("Open in Forgejo");
    expect(openInForgeLabel("github")).toBe("Open in GitHub");
    expect(openInForgeLabel(" GitLab ")).toBe("Open in GitLab");
    expect(openInForgeLabel("custom-host")).toBe("Open pull request");
    expect(openInForgeLabel(null)).toBe("Open pull request");
    expect(openInForgeLabel(null, undefined, "Open pull requests")).toBe(
      "Open pull requests",
    );
    expect(openInForgeLabel("forgejo", undefined, "Open pull requests")).toBe(
      "Open in Forgejo",
    );
    expect(openInForgeLabel("forgejo", "PR #7")).toBe("Open PR #7 in Forgejo");
    expect(openInForgeLabel("github", "pull request #12")).toBe(
      "Open pull request #12 in GitHub",
    );
    expect(openInForgeLabel(undefined, "PR #7")).toBe("Open PR #7");
  });
});
