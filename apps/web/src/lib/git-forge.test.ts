import { describe, expect, it } from "vitest";
import {
  browserForgeUrl,
  forgePullRequestsUrl,
  gitForgeDisplayName,
  openInForgeLabel,
} from "./git-forge";

describe("gitForgeDisplayName", () => {
  it("returns display names for known providers", () => {
    expect(gitForgeDisplayName("forgejo")).toBe("Forgejo");
    expect(gitForgeDisplayName("github")).toBe("GitHub");
    expect(gitForgeDisplayName("gitlab")).toBe("GitLab");
    expect(gitForgeDisplayName("GitLab")).toBe("GitLab");
  });

  it("returns null for unknown or missing providers", () => {
    expect(gitForgeDisplayName(null)).toBeNull();
    expect(gitForgeDisplayName(undefined)).toBeNull();
    expect(gitForgeDisplayName("")).toBeNull();
    expect(gitForgeDisplayName("custom-host")).toBeNull();
  });
});

describe("browserForgeUrl", () => {
  it("rewrites internal Compose Forgejo host to localhost", () => {
    expect(browserForgeUrl("http://forgejo:3000/team/app/pulls/4")).toBe(
      "http://localhost:3000/team/app/pulls/4",
    );
  });

  it("leaves external forge URLs untouched", () => {
    expect(browserForgeUrl("https://github.com/org/repo/pull/12")).toBe(
      "https://github.com/org/repo/pull/12",
    );
    expect(
      browserForgeUrl("https://gitlab.com/org/repo/-/merge_requests/3"),
    ).toBe("https://gitlab.com/org/repo/-/merge_requests/3");
  });
});

describe("forgePullRequestsUrl", () => {
  it("resolves provider-specific pull request list URLs", () => {
    expect(
      forgePullRequestsUrl("https://forge.example.com/team/app", "forgejo"),
    ).toBe("https://forge.example.com/team/app/pulls");
    expect(forgePullRequestsUrl("https://github.com/org/repo", "github")).toBe(
      "https://github.com/org/repo/pulls",
    );
    expect(
      forgePullRequestsUrl("https://git.internal.test/org/repo", "gitlab"),
    ).toBe("https://git.internal.test/org/repo/-/merge_requests");
  });

  it("strips trailing slashes and .git suffix and rewrites internal Forgejo URL", () => {
    expect(
      forgePullRequestsUrl("http://forgejo:3000/team/app.git/", "forgejo"),
    ).toBe("http://localhost:3000/team/app/pulls");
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
    expect(openInForgeLabel("gitlab")).toBe("Open in GitLab");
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
