import remarkGfm from "remark-gfm";
import { Streamdown, type Components } from "streamdown";
import { Link } from "@tanstack/react-router";
import type { IndexedContextArtifact } from "@concord/contracts";
import { Children, type ReactNode } from "react";
import {
  artifactNavigationSearch,
  type ProductNavigationContext,
} from "@/lib/artifact-navigation";
import { useWorkspaceSlug } from "@/lib/workspace-route";

function escapedLabel(label: string) {
  return label
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
}

function fragment(target: string) {
  const separator = target.includes("#")
    ? "#"
    : target.includes("^")
      ? "^"
      : null;
  if (!separator) return undefined;
  const value = target.slice(
    target.indexOf(separator) + (separator === "#" ? 1 : 0),
  );
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s^-]/g, "")
    .replace(/\s+/g, "-");
}

function headingId(children: ReactNode) {
  return Children.toArray(children)
    .filter(
      (child): child is string | number =>
        typeof child === "string" || typeof child === "number",
    )
    .join("")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-");
}

function unresolvedArtifactReference(
  link: IndexedContextArtifact["links"][number],
) {
  if (link.resolvedTargetArtifactId !== null || link.kind === "markdown-image")
    return false;
  const target = link.target.split(/[#^]/, 1)[0] ?? "";
  return (
    !/^[a-z][a-z\d+.-]*:/i.test(target) &&
    !target.startsWith("//") &&
    (!target.includes(".") || target.toLowerCase().endsWith(".md"))
  );
}

function renderableMarkdown(artifact: IndexedContextArtifact) {
  let cursor = 0;
  let markdown = "";
  for (const link of artifact.links
    .filter(
      (item) =>
        item.kind === "wikilink" ||
        (item.kind === "embed" &&
          (item.targetPath !== null ||
            !item.target.split(/[#^]/, 1)[0]?.includes(".") ||
            item.target.split(/[#^]/, 1)[0]?.endsWith(".md"))),
    )
    .toSorted((a, b) => a.start - b.start)) {
    if (link.start < cursor) continue;
    markdown += artifact.markdown.slice(cursor, link.start);
    markdown += `[${escapedLabel(link.label)}](#concord-${link.kind}-${link.start})`;
    cursor = link.end;
  }
  return markdown + artifact.markdown.slice(cursor);
}

export function ArtifactMarkdown({
  artifact,
  workspaceId,
  revision,
  navigation,
}: {
  artifact: IndexedContextArtifact;
  workspaceId: string;
  revision: string;
  navigation?: ProductNavigationContext;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const components: Components = {
    a: ({ href, children }) => {
      const concordLink = /^#concord-(wikilink|embed)-(\d+)$/.exec(href ?? "");
      let decodedHref = href;
      try {
        decodedHref = href ? decodeURIComponent(href) : href;
      } catch {}
      const link = artifact.links.find((item) =>
        concordLink
          ? item.kind === concordLink[1] &&
            item.start === Number(concordLink[2])
          : item.target === decodedHref,
      );
      if (link?.kind === "embed")
        return (
          <span className="my-2 inline-flex max-w-full flex-col gap-1 border-l-4 border-primary bg-card px-3 py-2 align-middle">
            <span className="font-mono text-[.62rem] tracking-[.1em] text-primary uppercase">
              Embedded artifact
            </span>
            {link.resolvedTargetArtifactId && link.targetPath ? (
              <Link
                to="/$workspaceSlug/artifacts/$"
                params={{ workspaceSlug, _splat: link.targetPath }}
                search={artifactNavigationSearch(revision, navigation)}
                hash={fragment(link.target) ?? ""}
              >
                {children}
              </Link>
            ) : (
              <span>{children}</span>
            )}
            <code className="overflow-wrap-anywhere font-mono text-[.65rem] text-muted-foreground">
              {link.resolvedTargetArtifactId
                ? link.targetPath
                : `Unresolved: ${link.target}`}
            </code>
          </span>
        );
      if (link?.resolvedTargetArtifactId && link.targetPath)
        return (
          <Link
            to="/$workspaceSlug/artifacts/$"
            params={{ workspaceSlug, _splat: link.targetPath }}
            search={artifactNavigationSearch(revision, navigation)}
            hash={fragment(link.target) ?? ""}
          >
            {children}
          </Link>
        );
      if (link && unresolvedArtifactReference(link))
        return (
          <span className="inline-flex max-w-full flex-col gap-1">
            <span>{children}</span>
            <code className="overflow-wrap-anywhere font-mono text-[.65rem] text-destructive">
              Unresolved: {link.target}
            </code>
          </span>
        );
      return (
        <a href={href} rel="noreferrer">
          {children}
        </a>
      );
    },
    h1: ({ children }) => <h1 id={headingId(children)}>{children}</h1>,
    h2: ({ children }) => <h2 id={headingId(children)}>{children}</h2>,
    h3: ({ children }) => <h3 id={headingId(children)}>{children}</h3>,
    h4: ({ children }) => <h4 id={headingId(children)}>{children}</h4>,
  };
  return (
    <Streamdown
      mode="static"
      remarkPlugins={[remarkGfm]}
      components={components}
    >
      {renderableMarkdown(artifact)}
    </Streamdown>
  );
}
