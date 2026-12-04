const providerDisplayNames: Record<string, string> = {
  forgejo: "Forgejo",
  github: "GitHub",
  gitlab: "GitLab",
};

export function gitForgeDisplayName(provider?: string | null): string | null {
  if (!provider) return null;
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return null;
  return providerDisplayNames[normalized] ?? null;
}

export function browserForgeUrl(url: string): string {
  const hostname =
    typeof window !== "undefined"
      ? window.location.hostname || "localhost"
      : "localhost";
  return url.replace("http://forgejo:3000", `http://${hostname}:3000`);
}

function isGitLabUrl(repositoryUrl: string): boolean {
  try {
    const hostname = new URL(repositoryUrl).hostname.toLowerCase();
    return (
      hostname === "gitlab.com" ||
      hostname.startsWith("gitlab.") ||
      hostname.includes(".gitlab.")
    );
  } catch {
    return false;
  }
}

export function forgePullRequestsUrl(
  repositoryUrl: string,
  provider?: string | null,
): string {
  const base = repositoryUrl.replace(/\/+$/, "").replace(/\.git$/i, "");
  const normalized = provider?.trim().toLowerCase();
  const isGitLab = normalized ? normalized === "gitlab" : isGitLabUrl(base);
  const path = isGitLab ? "/-/merge_requests" : "/pulls";
  return browserForgeUrl(`${base}${path}`);
}

export function openInForgeLabel(
  provider?: string | null,
  subject?: string,
  fallback = "Open pull request",
): string {
  const name = gitForgeDisplayName(provider);
  if (subject) {
    return name ? `Open ${subject} in ${name}` : `Open ${subject}`;
  }
  return name ? `Open in ${name}` : fallback;
}
